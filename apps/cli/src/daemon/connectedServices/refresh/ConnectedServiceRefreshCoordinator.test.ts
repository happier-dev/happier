import '@/testkit/http/vendorNetworkGuard';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, afterEach, describe, expect, it, vi } from 'vitest';
import axios, { AxiosError, AxiosHeaders } from 'axios';

import {
  ConnectedServiceBindingsV2IngressSchema,
  FeaturesResponseSchema,
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
  sealAccountScopedBlobCiphertext,
  openQualifiedConnectedAccountContentEnvelope,
} from '@happier-dev/protocol';
import { parseQualifiedConnectedAccountCredentialPlaintextV1, projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { QualifiedConnectedAccountListResponseV4Schema, QualifiedConnectedAccountCredentialHealthPatchV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema, QualifiedConnectedAccountCredentialMutationSuccessV4Schema, QualifiedConnectedAccountRefreshLeaseV4Schema, QualifiedConnectedAccountRefreshLeaseResponseV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type {
  ConnectedServiceCredentialRevisionV1,
  QualifiedConnectedAccountCredentialSnapshotV4,
  QualifiedConnectedAccountGroupV4,
} from '@happier-dev/protocol';

import type { Credentials, StoredCredentials } from '@/persistence';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import type { ApiClient } from '@/api/api';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import { readRegistryCatalogHook } from '@/agent/catalog/runtimeEntry';
import { resolveConnectedServiceMaterializedHomeRoot } from '@/daemon/connectedServices/catalogHooks';
import type { materializeConnectedServicesForSpawn } from '../materialize/materializeConnectedServicesForSpawn';
import { logger } from '@/ui/logger';
import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '../connectedServiceChildEnvironment';
import {
  computeClaudeSubscriptionAccessTokenFingerprint,
} from '@happier-dev/plugins-claude/agent/auth/services/cloud/refreshBridge';
import { resolveConnectedServiceMaterializedRootDir } from '../materialize/resolveConnectedServiceMaterializedRootDir';
import { resolveConnectedServiceGroupHomeDir } from '../homes/resolveConnectedServiceHomeDir';
import {
  classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh,
  ConnectedServiceRefreshCoordinator,
  type QualifiedConnectedAccountRefreshRuntime,
} from './ConnectedServiceRefreshCoordinator';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from '../requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { resolveFirstPartyLegacyConnectedServiceIdForQualifiedServiceKey } from '@/plugins/projection/registry/connectedAccountPurposeCompatibility';
import { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID, type BuiltInLegacyConnectedAccountCompatibility } from '@happier-dev/protocol/connect/generatedBuiltInLegacyConnectedAccountCompatibility';
import { ConnectedServiceCredentialRecordV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createConnectedAccountPurposeBindingOwner } from '../purposeBindings/ConnectedAccountPurposeBindingOwner';
import { startConnectedServiceRefreshLoop } from './startConnectedServiceRefreshLoop';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry } from '../accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { readConnectedServiceRuntimeAuthFailureSourceBinding } from '../runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '../runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { computeConnectedServiceAccessTokenFingerprint } from './credentialFreshness/tokenFingerprint';
import { createRpcCallError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { applyConnectedServiceRefreshToSessions } from '@/daemon/startup/connectedServiceRefreshSessionNotifications';
import { createConnectedServiceAuthGenerationApplyFailureError } from '../runtimeAuth/connectedServiceAuthGenerationApplyFailure';
import { applyConnectedServiceAuthGenerationToTrackedSession, type SwitchSessionConnectedServiceAuthInput } from '../sessionAuthSwitch/switchSessionConnectedServiceAuth';

// Home admits an E2EE credential write against the Account's current encryption identity.
const accountHome = vi.hoisted(() => ({ answer: vi.fn<() => unknown>() }));
vi.mock('@/api/client/credentialAxios', async importOriginal => {
  const { answerAccountEncryptionCurrentness } = await import('@/testkit/http/accountEncryptionCurrentnessHome');
  return answerAccountEncryptionCurrentness(await importOriginal<typeof import('@/api/client/credentialAxios')>(), accountHome.answer);
});

let pluginLease: PluginRuntimeRegistryLease;
beforeAll(async () => {
  pluginLease = await pluginReloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
      contributes: getResolvedContributionRegistry(),
      pluginIds: ['happier.agent.codex', 'happier.agent.claude'],
      resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({ kind: 'development', registeredRootId: `refresh-fixture:${pluginId}`, canonicalRoot: rootPath, observedRevision: 1 }),
    }),
  });
});
afterAll(async () => {
  await pluginLease?.release();
  await pluginReloadController.shutdown({ timeoutMs: 5_000 });
});

const {
  materializeConnectedServicesForSpawnOverride,
  getConnectedServiceMaterializedHomeFreshnessOverride,
} = vi.hoisted(() => ({
  materializeConnectedServicesForSpawnOverride: vi.fn(),
  getConnectedServiceMaterializedHomeFreshnessOverride: vi.fn(),
}));

async function writeClaudeCodeCredentialsFile(input: Readonly<{
  claudeConfigDir: string;
  payload: unknown;
}>): Promise<void> {
  await mkdir(input.claudeConfigDir, { recursive: true });
  await writeFile(
    join(input.claudeConfigDir, '.credentials.json'),
    `${JSON.stringify(input.payload)}\n`,
    { mode: 0o600 },
  );
}

vi.mock('@/daemon/connectedServices/catalogHooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/connectedServices/catalogHooks')>();
  return {
    ...actual,
    getConnectedServiceMaterializedHomeFreshness: vi.fn(async (agentId: CatalogAgentId) => {
      const override = getConnectedServiceMaterializedHomeFreshnessOverride(agentId);
      if (override !== undefined) return override;
      return await actual.getConnectedServiceMaterializedHomeFreshness(agentId);
    }),
  };
});

vi.mock('../materialize/materializeConnectedServicesForSpawn', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../materialize/materializeConnectedServicesForSpawn')>();
  return {
    ...actual,
    materializeConnectedServicesForSpawn: vi.fn(async (
      params: Parameters<typeof actual.materializeConnectedServicesForSpawn>[0],
    ) => {
      const override = materializeConnectedServicesForSpawnOverride(params.agentId);
      if (override === undefined) {
        return null;
      }
      const { resolveConnectedServiceMaterializedRootDir } = await import(
        '../materialize/resolveConnectedServiceMaterializedRootDir'
      );
      return await override({
        ...params,
        rootDir: resolveConnectedServiceMaterializedRootDir(params),
      });
    }),
  };
});

afterEach(() => {
  materializeConnectedServicesForSpawnOverride.mockReset();
  getConnectedServiceMaterializedHomeFreshnessOverride.mockReset();
  vi.restoreAllMocks();
});

type LegacyFetchResponseFixture = Readonly<{
  ok?: boolean;
  status?: number;
  statusText?: string;
  headers?: ResponseInit['headers'];
  text?: () => Promise<string>;
  json?: () => Promise<unknown>;
}>;

function installGlobalFetchMock<TArgs extends readonly unknown[]>(
  fetchMock: (...args: TArgs) => Promise<LegacyFetchResponseFixture>,
): void {
  vi.stubGlobal('fetch', async (...args: TArgs) => {
    const response = await fetchMock(...args);
    if (response instanceof Response) return response;
    const body = response.ok !== false && typeof response.json === 'function'
      ? JSON.stringify(await response.json())
      : typeof response.text === 'function'
        ? await response.text()
        : JSON.stringify(typeof response.json === 'function' ? await response.json() : null);
    return new Response(body, {
      status: response.status ?? (response.ok === false ? 500 : 200),
      statusText: response.statusText,
      headers: response.headers,
    });
  });
}

const qualifiedCredentialBoundaryApis = new WeakSet<ApiClient>();
const qualifiedCredentialBoundaryHealth = new WeakMap<ApiClient, QualifiedConnectedAccountCredentialSnapshotV4['health']>();
const qualifiedCredentialBoundaryMetadata = new WeakMap<ApiClient, Map<string, QualifiedConnectedAccountCredentialSnapshotV4['metadata']>>();

function createRefreshCoordinator(
  params: ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0],
): ConnectedServiceRefreshCoordinator {
  // Plugins and the host share the same genuine clock boundary.
  vi.spyOn(Date, 'now').mockImplementation(params.now);
  let qualifiedConnectedAccountRuntime =
    params.qualifiedConnectedAccountRuntime
    ?? (qualifiedCredentialBoundaryApis.has(params.api) ? createQualifiedServerBoundary(params) : undefined);
  if (qualifiedConnectedAccountRuntime?.resolvePeerClass() === 'advertised_v4' && !qualifiedConnectedAccountRuntime.readCredential) {
    // The fake server's V4 read projects its same retained row. Only the HTTP
    // boundary is substituted; qualified identity, mode and content opening stay real.
    qualifiedConnectedAccountRuntime = { ...qualifiedConnectedAccountRuntime, readCredential: async ({ ref }) => {
      const serviceId = resolveFirstPartyLegacyConnectedServiceIdForQualifiedServiceKey(`${ref.service.pluginId}/${ref.service.localId}`);
      if (!serviceId) throw new Error('Fixture service has no retained credential row');
      const binding = { serviceId, profileId: ref.accountId };
      const mode = await params.api.getAccountEncryptionMode();
      const stored = mode === 'plain'
        ? await params.api.getConnectedServiceCredentialPlain(binding)
        : await params.api.getConnectedServiceCredentialSealed(binding);
      if (!stored) return null;
      const plain = 'content' in stored ? ConnectedServiceCredentialRecordV1Schema.parse(stored.content.v) : null;
      const kind = plain?.kind ?? ('metadata' in stored ? stored.metadata?.kind : undefined);
      if (kind !== 'oauth' && kind !== 'token') throw new Error('Fixture credential kind is unavailable');
      const compatibility: BuiltInLegacyConnectedAccountCompatibility = BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID[serviceId];
      return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref,
        authenticationModeId: compatibility.authenticationModeByCredentialKind[kind],
        revisionSemantics: stored.revisionSemantics, credentialRevision: stored.credentialRevision,
        configurationRevision: null,
        content: 'content' in stored ? stored.content : { t: 'encrypted', c: stored.sealed.ciphertext },
        metadata: { scopes: [] },
      });
    } };
  }
  const resolveQualifiedPurposeBindingSnapshot =
    params.resolveQualifiedPurposeBindingSnapshot
    ?? (async (input: Readonly<{
      agentId: CatalogAgentId;
      connectedServicesBindingsRaw: unknown;
    }>) => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
      agentId: input.agentId,
      bindings: ConnectedServiceBindingsV2IngressSchema.parse(
        input.connectedServicesBindingsRaw,
      ),
      contributions: getResolvedContributionRegistry(),
    }));
  return new ConnectedServiceRefreshCoordinator({
    ...params,
    resolveQualifiedPurposeBindingSnapshot,
    ...(qualifiedConnectedAccountRuntime
      ? { qualifiedConnectedAccountRuntime }
      : {}),
  });
}

/** Completes API boundary fakes with the revision/lease contract returned by the real server. */
function completeCredentialAuthorityBoundaryFixture(api: ApiClient): void {
  // Boundary fixtures intentionally use dynamic method replacement so focused scenarios share one
  // realistic server contract while race tests remain free to provide explicit superseding revisions.
  const boundary = api as any;
  const revisions = new Map<string, string>();
  const persistedRepresentations = new Map<string, Record<string, unknown>>();
  let revisionSequence = 0;
  const fallbackRevision = 'csr_abcdefghijklmnopqrstuv';
  const keyOf = (params: { serviceId: string; profileId: string }) => `${params.serviceId}::${params.profileId}`;
  const mintRevision = () => `csr_${String(++revisionSequence).padStart(22, '0')}`;
  const originalCredentialReaders = {
    getConnectedServiceCredentialPlain: boundary.getConnectedServiceCredentialPlain,
    getConnectedServiceCredentialSealed: boundary.getConnectedServiceCredentialSealed,
  } as const;

  if (typeof boundary.getAccountEncryptionMode !== 'function') {
    boundary.getAccountEncryptionMode = vi.fn(async () =>
      typeof originalCredentialReaders.getConnectedServiceCredentialPlain === 'function'
        ? 'plain'
        : 'e2ee',
    );
  }

  for (const methodName of ['getConnectedServiceCredentialPlain', 'getConnectedServiceCredentialSealed'] as const) {
    const original = originalCredentialReaders[methodName];
    if (typeof original !== 'function') continue;
    boundary[methodName] = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      const result = await original.call(boundary, params);
      if (!result) return result;
      const key = keyOf(params);
      const persistedRepresentation = persistedRepresentations.get(key);
      const credentialRevision = typeof result.credentialRevision === 'string'
        ? result.credentialRevision
        : revisions.get(key) ?? fallbackRevision;
      revisions.set(key, credentialRevision);
      return {
        ...result,
        ...(typeof result.credentialRevision !== 'string' && persistedRepresentation
          ? persistedRepresentation
          : {}),
        revisionSemantics: 'revisioned',
        credentialRevision,
      };
    });
  }

  const originalLease = boundary.acquireConnectedServiceRefreshLease;
  if (typeof originalLease === 'function') {
    boundary.acquireConnectedServiceRefreshLease = vi.fn(async (params: {
      serviceId: string;
      profileId: string;
      machineId: string;
      ownerId?: string;
      expectedCredentialRevision?: string;
    }) => {
      const result = await originalLease.call(boundary, params);
      const key = keyOf(params);
      const credentialRevision = typeof result.credentialRevision === 'string'
        ? result.credentialRevision
        : revisions.get(key) ?? params.expectedCredentialRevision ?? fallbackRevision;
      revisions.set(key, credentialRevision);
      return {
        ...result,
        ownerId: typeof result.ownerId === 'string' ? result.ownerId : params.ownerId ?? params.machineId,
        credentialRevision,
      };
    });
  }

  for (const methodName of ['registerConnectedServiceCredentialPlain', 'registerConnectedServiceCredentialSealed'] as const) {
    const original = boundary[methodName];
    if (typeof original !== 'function') continue;
    boundary[methodName] = vi.fn(async (params: {
      serviceId: string;
      profileId: string;
      content?: unknown;
      sealed?: unknown;
      metadata?: unknown;
    }) => {
      const result = await original.call(boundary, params);
      if (result && typeof result === 'object' && 'error' in result) return result;
      const key = keyOf(params);
      const readerName = methodName === 'registerConnectedServiceCredentialPlain'
        ? 'getConnectedServiceCredentialPlain'
        : 'getConnectedServiceCredentialSealed';
      const canonicalReader = originalCredentialReaders[readerName];
      const canonicalAfterMutation = typeof canonicalReader === 'function'
        ? await canonicalReader.call(boundary, params)
        : null;
      const credentialRevision = result && typeof result === 'object' && typeof result.credentialRevision === 'string'
        ? result.credentialRevision
        : canonicalAfterMutation
          && typeof canonicalAfterMutation === 'object'
          && typeof canonicalAfterMutation.credentialRevision === 'string'
          ? canonicalAfterMutation.credentialRevision
          : mintRevision();
      revisions.set(key, credentialRevision);
      persistedRepresentations.set(key, params.content
        ? { content: params.content }
        : { sealed: params.sealed, metadata: params.metadata });
      return { success: true, credentialRevision };
    });
  }

  qualifiedCredentialBoundaryApis.add(api);
}

function createQualifiedServerBoundary(params: ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]): QualifiedConnectedAccountRefreshRuntime {
  // These methods are the fake server storage adapter, not a selected HTTP
  // transport. Its retained rows are surfaced only as qualified V4 snapshots.
  const api = params.api;
  const qualifiedMetadata = qualifiedCredentialBoundaryMetadata.get(api)
    ?? new Map<string, QualifiedConnectedAccountCredentialSnapshotV4['metadata']>();
  qualifiedCredentialBoundaryMetadata.set(api, qualifiedMetadata);
  const nativeBinding = (ref: { service: { pluginId: string; localId: string }; accountId: string }) => {
    const serviceId = resolveFirstPartyLegacyConnectedServiceIdForQualifiedServiceKey(`${ref.service.pluginId}/${ref.service.localId}`);
    if (!serviceId) throw new Error('Fixture service has no storage row');
    return { serviceId, profileId: ref.accountId };
  };
  const readCredential: QualifiedConnectedAccountRefreshRuntime['readCredential'] = async ({ ref }) => {
    const binding = nativeBinding(ref);
    const mode = await api.getAccountEncryptionMode();
    const stored = mode === 'plain' ? await api.getConnectedServiceCredentialPlain(binding) : await api.getConnectedServiceCredentialSealed(binding);
    if (!stored) return null;
    const kind = 'content' in stored ? ConnectedServiceCredentialRecordV1Schema.parse(stored.content.v).kind : stored.metadata?.kind;
    if (kind !== 'token' && kind !== 'oauth') throw new Error('Fixture kind unavailable');
    const compatibility: BuiltInLegacyConnectedAccountCompatibility = BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID[binding.serviceId];
    return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref, authenticationModeId: compatibility.authenticationModeByCredentialKind[kind],
      revisionSemantics: stored.revisionSemantics, credentialRevision: stored.credentialRevision, configurationRevision: null,
      content: 'content' in stored ? stored.content : { t: 'encrypted', c: stored.sealed.ciphertext },
      metadata: qualifiedMetadata.get(`${binding.serviceId}:${binding.profileId}`) ?? { scopes: [] },
      ...(qualifiedCredentialBoundaryHealth.has(api) ? { health: qualifiedCredentialBoundaryHealth.get(api) } : {}),
    });
  };
  accountHome.answer.mockImplementation(async () => (await createAccountEncryptionCurrentnessRequestFixture(params.credentials)()).data);
  const establishedRuntimeOwner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
    credentials: params.credentials, reloadController: pluginReloadController,
    getAccountEncryptionMode: () => api.getAccountEncryptionMode(), readCredential,
    configuration: { read: async () => null, secrets: { admit: async () => undefined, has: async () => false, read: async () => null } },
  });
  return {
    resolvePeerClass: () => 'advertised_v4', establishedRuntimeOwner, readCredential,
    acquireRefreshLease: async ({ lease }) => {
      const input = QualifiedConnectedAccountRefreshLeaseV4Schema.parse(lease);
      const result = await api.acquireConnectedServiceRefreshLease({ ...nativeBinding(input.ref), machineId: params.machineIdProvider(), ownerId: input.ownerId, expectedCredentialRevision: input.expectedCredentialRevision, leaseMs: input.ttlMs });
      return QualifiedConnectedAccountRefreshLeaseResponseV4Schema.parse({ ...result, ownerId: result.ownerId ?? input.ownerId, credentialRevision: result.credentialRevision ?? input.expectedCredentialRevision });
    },
    mutateCredentialHealth: async ({ patch }) => {
      const input = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(patch);
      if (input.expectedCredentialRevision === null) throw new Error('Expected a revisioned credential');
      await api.updateConnectedServiceCredentialHealth?.({ ...nativeBinding(input.ref), health: input.health, expectedCredentialRevision: input.expectedCredentialRevision });
      return { credentialRevision: input.expectedCredentialRevision, configurationRevision: input.expectedConfigurationRevision };
    },
    mutateCredential: async ({ mutation }) => {
      const input = QualifiedConnectedAccountCredentialMutationV4Schema.parse(mutation);
      const mode = await api.getAccountEncryptionMode();
      if (mode === 'unknown') throw new Error('Fixture account mode unavailable');
      const material = resolveCliAccountScopedCryptoMaterial(params.credentials);
      const opened = mode === 'plain'
        ? openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: input.content })
        : openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', material: material!, envelope: input.content });
      const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: input.ref, authenticationModeId: input.authenticationModeId, metadata: input.metadata, plaintext: opened });
      const record = ConnectedServiceCredentialRecordV1Schema.parse(projectQualifiedConnectedAccountCredentialPlaintextV1({ ref: input.ref, authenticationModeId: input.authenticationModeId, payload, metadata: input.metadata, now: params.now() }));
      const binding = nativeBinding(input.ref);
      qualifiedMetadata.set(`${binding.serviceId}:${binding.profileId}`, input.metadata);
      const result = mode === 'plain'
        ? await api.registerConnectedServiceCredentialPlain({ ...binding, content: { t: 'plain', v: record }, expectedCredentialRevision: input.expectedCredentialRevision, refreshLeaseOwnerId: input.refreshLeaseOwnerId })
        : await api.registerConnectedServiceCredentialSealed({ ...binding, sealed: { format: 'account_scoped_v1', ciphertext: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'connected_service_credential', material: material!, payload: record, randomBytes }) }, metadata: { kind: record.kind, expiresAt: record.expiresAt, providerAccountId: record.oauth?.providerAccountId ?? null, providerEmail: record.oauth?.providerEmail ?? null }, expectedCredentialRevision: input.expectedCredentialRevision, refreshLeaseOwnerId: input.refreshLeaseOwnerId });
      return QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse({ ...result, configurationRevision: null });
    },
  };
}

function createNeedsReauthRefreshHarness(params: Readonly<{
  expiresAt: number | null;
  now?: number;
  onCredentialHealthNotification?: ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]['onCredentialHealthNotification'];
}>): Readonly<{
  coordinator: ConnectedServiceRefreshCoordinator;
  api: ApiClient & Readonly<{
    acquireConnectedServiceRefreshLease: ReturnType<typeof vi.fn>;
    listConnectedServiceProfiles: ReturnType<typeof vi.fn>;
    registerConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
  }>;
  fetchMock: ReturnType<typeof vi.fn>;
}> {
  const now = params.now ?? 1_000_000;
  const credentials: Credentials = {
    token: 'happy-token',
    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
  };
  if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
  const record = buildConnectedServiceCredentialRecord({
    now,
    serviceId: 'openai-codex',
    profileId: 'work',
    kind: 'oauth',
    expiresAt: params.expiresAt,
    oauth: {
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
      idToken: 'fixture-id',
      scope: null,
      tokenType: null,
      providerAccountId: 'acct',
      providerEmail: null,
    },
  });
  let sealedCiphertext = sealAccountScopedBlobCiphertext({
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    kind: 'connected_service_credential',
    material: { type: 'legacy', secret: credentials.encryption.secret },
    payload: record,
    randomBytes: (length) => randomBytes(length),
  });
  let persistedExpiresAt = params.expiresAt;
  let credentialRevision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
  const api = {
    listConnectedServiceProfiles: vi.fn(async () => ({
      serviceId: 'openai-codex' as const,
      profiles: [{ profileId: 'work', status: 'needs_reauth' as const }],
    })),
    getConnectedServiceCredentialSealed: vi.fn(async () => ({
      sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
      metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: persistedExpiresAt },
      revisionSemantics: 'revisioned' as const,
      credentialRevision,
    })),
    acquireConnectedServiceRefreshLease: vi.fn(async () => ({
      acquired: true,
      leaseUntil: now + 60_000,
      ownerId: 'machine-1',
      credentialRevision,
    })),
    updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    registerConnectedServiceCredentialSealed: vi.fn(async (input) => {
      sealedCiphertext = input.sealed.ciphertext;
      persistedExpiresAt = input.metadata?.expiresAt ?? null;
      credentialRevision = 'csr_bbbbbbbbbbbbbbbbbbbbbb';
      return { success: true as const, credentialRevision };
    }),
  } as unknown as ApiClient & Readonly<{
    acquireConnectedServiceRefreshLease: ReturnType<typeof vi.fn>;
    listConnectedServiceProfiles: ReturnType<typeof vi.fn>;
    registerConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
  }>;
  const fetchMock = vi.fn(async () => ({
    ok: true,
    json: async () => ({
      access_token: 'new-access',
      refresh_token: 'new-refresh',
      expires_in: 3600,
    }),
  }));
  installGlobalFetchMock(fetchMock);
  completeCredentialAuthorityBoundaryFixture(api);
  return {
    api,
    fetchMock,
    coordinator: createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      ...(params.onCredentialHealthNotification
        ? { onCredentialHealthNotification: params.onCredentialHealthNotification }
        : {}),
    }),
  };
}

describe('ConnectedServiceRefreshCoordinator', () => {
  it('refuses an indeterminate qualified reader before any scalar read or mutation', async () => {
    const scalarRead = vi.fn(async () => { throw new Error('Scalar credential read forbidden'); });
    const network = vi.spyOn(axios, 'get').mockRejectedValue(new Error('HTTP read must not occur before qualified admission'));
    const readCredential = vi.fn(async () => null);
    const mutateCredential = vi.fn();
    const coordinator = createRefreshCoordinator({
      credentials: { token: 'fixture', encryption: null },
      api: { getAccountEncryptionMode: async () => 'plain', getConnectedServiceCredentialPlain: scalarRead } as unknown as ApiClient,
      machineIdProvider: () => 'fixture-machine', activeServerDir: '/tmp/qualified-read', baseDir: '/tmp/qualified-read',
      refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: () => 1_000,
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'indeterminate', establishedRuntimeOwner: { admitCredentialSeal: vi.fn(), invokeWithReceipt: vi.fn() },
        readCredential, mutateCredential, acquireRefreshLease: vi.fn(), mutateCredentialHealth: vi.fn(),
      },
    });
    await expect(coordinator.refreshConnectedServiceCredentialForQuota({ serviceId: 'openai-codex', profileId: 'work', force: true }))
      .rejects.toMatchObject({ code: 'connected_account_capability_indeterminate' });
    expect(scalarRead).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
    expect(readCredential).not.toHaveBeenCalled();
    expect(mutateCredential).not.toHaveBeenCalled();
  });
  it('sanitizes qualified refresh exceptions and omits provider-defined account identity', async () => {
    const service = { pluginId: 'acme.provider', localId: 'accounts' } as const;
    const accountId = 'person@example.test';
    const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const error = Object.assign(
      new Error(`EACCES opening /Users/alice/.config/provider and C:\\Users\\Alice\\provider for ${accountId}`),
      { code: 'EACCES' },
    );
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const coordinator = createRefreshCoordinator({
      api: {} as ApiClient,
      credentials: {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      },
      machineIdProvider: () => 'machine-1',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => 1_000_000,
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4',
        establishedRuntimeOwner: { admitCredentialSeal: vi.fn(), invokeWithReceipt: vi.fn() },
        mutateCredentialHealth: vi.fn(),
        readCredential: vi.fn(async () => QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
          ref: { service, accountId },
          authenticationModeId: 'oauth',
          configurationRevision: null,
          content: { t: 'plain', v: {} },
          metadata: { scopes: [] },
          revisionSemantics: 'revisioned',
          credentialRevision,
        })),
        acquireRefreshLease: vi.fn(async () => { throw error; }),
        mutateCredential: vi.fn(),
      },
    });

    await expect(coordinator.refreshQualifiedConnectedAccountCredentialForRequestAuth({
      account: { service, accountId },
      expectedCredentialRevision: credentialRevision,
    })).resolves.toBe(false);

    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).toContain('acme.provider');
    expect(logged).toContain('EACCES');
    expect(logged).not.toContain(accountId);
    expect(logged).not.toContain('/Users/alice');
    expect(logged).not.toContain('C:\\\\Users\\\\Alice');
    expect(logged).not.toContain('at ');
  });

  it('classifies a qualified retained GitHub PAT as non-OAuth before any lease or provider effect', async () => {
    const now = 1_000_000;
    const credentialRevision =
      'csr_0123456789ABCDEFGHJKMNPQRS';
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: {
        type: 'legacy',
        secret: new Uint8Array(32).fill(31),
      },
    };
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'github',
      profileId: 'work',
      kind: 'token',
      token: {
        token: 'github-pat',
        providerAccountId: 'octocat',
        providerEmail: null,
      },
    });
    const acquireConnectedServiceRefreshLease = vi.fn();
    const registerConnectedServiceCredentialPlain = vi.fn();
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        content: { t: 'plain' as const, v: record },
        revisionSemantics: 'revisioned' as const,
        credentialRevision,
      })),
      acquireConnectedServiceRefreshLease,
      registerConnectedServiceCredentialPlain,
    } as unknown as ApiClient;
    const invokeWithReceipt = vi.fn();
    const readCredential = vi.fn(async ({ ref }: Parameters<QualifiedConnectedAccountRefreshRuntime['readCredential']>[0]) => QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref, authenticationModeId: 'fine-grained-pat', revisionSemantics: 'revisioned', credentialRevision,
      configurationRevision: null, content: { t: 'plain', v: record }, metadata: { scopes: [] },
    }));
    const acquireRefreshLease = vi.fn();
    const mutateCredential = vi.fn();
    const mutateCredentialHealth = vi.fn();
    const providerFetch = vi.fn();
    vi.stubGlobal('fetch', providerFetch as unknown as typeof fetch);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4',
        establishedRuntimeOwner: {
          admitCredentialSeal: vi.fn(),
          invokeWithReceipt,
        } as never,
        readCredential,
        acquireRefreshLease,
        mutateCredential,
        mutateCredentialHealth,
      },
    });

    const result =
      await coordinator
        .refreshConnectedServiceCredentialForRuntimeAuthFailure({
          serviceId: 'github',
          profileId: 'work',
        });

    expect(result.status).toBe('not_oauth');
    expect(acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(registerConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    expect(invokeWithReceipt).not.toHaveBeenCalled();
    expect(readCredential).toHaveBeenCalled();
    expect(acquireRefreshLease).not.toHaveBeenCalled();
    expect(mutateCredential).not.toHaveBeenCalled();
    expect(mutateCredentialHealth).not.toHaveBeenCalled();
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it('classifies materialization diagnostics without turning local runtime-home failures into provider 403', () => {
    expect(classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh({
      code: 'claude_subscription_missing_claude_code_scope',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'missing_required_scope',
      credentialRefreshFailure: {
        category: 'provider_403',
        providerStatus: 403,
        providerErrorCode: 'claude_subscription_missing_claude_code_scope',
      },
    })).toEqual({
      category: 'provider_403',
      providerStatus: 403,
      providerErrorCode: 'claude_subscription_missing_claude_code_scope',
    });

    expect(classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh({
      code: 'claude_subscription_native_auth_materialization_failed',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'credential_file_write_failed',
    })).toEqual({
      category: 'unknown',
      providerErrorCode: 'claude_subscription_native_auth_materialization_failed',
    });

    expect(classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh({
      code: 'claude_subscription_native_auth_materialization_failed',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'missing_access_token',
      credentialRefreshFailure: {
        category: 'missing_access_token',
        providerErrorCode: 'claude_subscription_native_auth_materialization_failed',
      },
    })).toEqual({
      category: 'missing_access_token',
      providerErrorCode: 'claude_subscription_native_auth_materialization_failed',
    });

    expect(classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh({
      code: 'claude_subscription_native_auth_materialization_failed',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'missing_refresh_token',
      credentialRefreshFailure: {
        category: 'missing_refresh_token',
        providerErrorCode: 'claude_subscription_native_auth_materialization_failed',
      },
    })).toEqual({
      category: 'missing_refresh_token',
      providerErrorCode: 'claude_subscription_native_auth_materialization_failed',
    });

    expect(classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh({
      code: 'claude_subscription_native_auth_keychain_write_failed',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'keychain_write_failed',
    })).toEqual({
      category: 'unknown',
      providerErrorCode: 'claude_subscription_native_auth_keychain_write_failed',
    });
  });

  it('rejects post-persist same-token ABA when canonical revision differs from the mutation revision', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-post-persist-aba-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-post-persist-aba-'));
    const now = 1_000_000;
    const sourceRevision = 'csr_abcdefghijklmnopqrstuv';
    const mintedRevision = 'csr_bcdefghijklmnopqrstuvw';
    const supersedingRevision = 'csr_cdefghijklmnopqrstuvwx';
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(31) },
    };
    let record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now - 1,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    let persisted = false;
    const updateConnectedServiceCredentialHealth = vi.fn(async () => undefined);
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => {
        return {
          credentialRevision: persisted ? supersedingRevision : sourceRevision,
          content: { t: 'plain' as const, v: record },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({
        acquired: true,
        leaseUntil: now + 60_000,
        ownerId: 'machine-1:daemon-a',
        credentialRevision: sourceRevision,
      })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof record } }) => {
        record = params.content.v;
        // A replacement commits after this refresh's write, retaining its token
        // values but advancing the canonical revision before adoption.
        persisted = true;
        return { success: true as const, credentialRevision: mintedRevision };
      }),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    installGlobalFetchMock(vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 3600,
      }),
    })));

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const result = await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
    });

    expect(result).toBeNull();
    expect(persisted).toBe(true);
    expect(updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
  });

  it('refreshes an expiring openai-codex credential and re-materializes for active spawn targets', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        id_token: 'new-id',
        expires_in: 3600,
      }),
    }));
    installGlobalFetchMock(fetchMock);

    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
    });

    await coordinator.tickOnce();
    await vi.waitFor(() => expect(onAuthUpdated).toHaveBeenCalled());

    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(api.registerConnectedServiceCredentialSealed).toHaveBeenCalledTimes(1);

    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      binding: { serviceId: 'openai-codex', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 123, agentId: 'codex' })],
    }));
    const codexHome = join(activeServerDir, 'daemon', 'connected-services', 'homes', 'openai-codex', 'work', 'codex', 'codex-home');
    await expect(readFile(join(codexHome, 'auth.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refreshes plaintext credentials for plaintext accounts', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-plain-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-plain-server-refresh-'));

    const credentials: StoredCredentials = {
      token: 'happy-token',
      encryption: null,
    };

    const now = 1_000_000;
    let record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof record } }) => {
        record = params.content.v;
      }),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'plain-new-access',
        refresh_token: 'plain-new-refresh',
        id_token: 'plain-new-id',
        expires_in: 3600,
      }),
    }));
    installGlobalFetchMock(fetchMock);

    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-plain',
    });

    await coordinator.tickOnce();
    await vi.waitFor(() => expect(onAuthUpdated).toHaveBeenCalled());

    expect(api.getConnectedServiceCredentialPlain).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'work',
    });
    expect(api.registerConnectedServiceCredentialPlain).toHaveBeenCalledTimes(1);
    expect(api.registerConnectedServiceCredentialSealed).not.toHaveBeenCalled();

    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      binding: { serviceId: 'openai-codex', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 123, agentId: 'codex' })],
    }));
    const codexHome = join(activeServerDir, 'daemon', 'connected-services', 'homes', 'openai-codex', 'work', 'codex', 'codex-home');
    await expect(readFile(join(codexHome, 'auth.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('force-refreshes Codex ChatGPT bridge credentials without a finite expiry', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        credentialRevision,
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: null },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
        credentialRevision = 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1';
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'bridge-new-access',
        refresh_token: 'bridge-new-refresh',
        id_token: 'bridge-new-id',
        expires_in: 3600,
      }),
    }));
    installGlobalFetchMock(fetchMock);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      refreshAttemptId: 'codex-refresh-attempt-force',
      selection: {
        kind: 'profile',
        serviceId: 'openai-codex',
        profileId: 'work',
      },
      chatgptPlanType: 'plus',
      forceRefresh: true,
      expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    })).resolves.toEqual({
      accessToken: 'bridge-new-access',
      chatgptAccountId: 'acct',
      chatgptPlanType: 'plus',
      credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
    });

    expect(fetchMock).toHaveBeenCalled();
    expect(api.registerConnectedServiceCredentialSealed).toHaveBeenCalledTimes(1);
  });

  it('settles a delayed bridge refresh once and lets an admitted retry adopt its authoritative result', async () => {
    vi.useFakeTimers();
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    const now = 1_000_000;
    let credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    let record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        credentialRevision,
        content: { t: 'plain' as const, v: record },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof record } }) => {
        record = params.content.v;
        credentialRevision = 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1';
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    let markProviderStarted!: () => void;
    const providerStarted = new Promise<void>((resolve) => { markProviderStarted = resolve; });
    const fetchMock = vi.fn(async () => {
      markProviderStarted();
      await new Promise<void>((resolve) => setTimeout(resolve, 10_001));
      return {
        ok: true,
        json: async () => ({
          access_token: 'one-authoritative-access',
          refresh_token: 'one-authoritative-refresh',
          expires_in: 3600,
        }),
      };
    });
    installGlobalFetchMock(fetchMock);
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });
    const request = {
      refreshAttemptId: 'codex-refresh-attempt-delayed',
      selection: { kind: 'profile' as const, serviceId: 'openai-codex' as const, profileId: 'work' },
      chatgptPlanType: 'plus',
      forceRefresh: true,
      expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS' as const,
    };

    const admitted = coordinator.refreshOpenAiCodexChatGptTokensForBridge(request);
    await providerStarted;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const retryWhileAdmitted = coordinator.refreshOpenAiCodexChatGptTokensForBridge(request);
    await vi.advanceTimersByTimeAsync(10_001);
    const expected = {
      accessToken: 'one-authoritative-access',
      chatgptAccountId: 'acct',
      chatgptPlanType: 'plus',
      credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
    };
    await expect(admitted).resolves.toEqual(expected);
    await expect(retryWhileAdmitted).resolves.toEqual(expected);
    await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge(request)).resolves.toEqual(expected);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(api.registerConnectedServiceCredentialPlain).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('retains settled refresh attempt receipts across more than 256 account bindings', async () => {
    const credentials: Credentials = { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } };
    const now = 1_000_000;
    const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async ({ profileId }: { profileId: string }) => ({
        credentialRevision: revision,
        content: { t: 'plain' as const, v: buildConnectedServiceCredentialRecord({
          now, serviceId: 'openai-codex', profileId, kind: 'oauth', expiresAt: null,
          oauth: { accessToken: 'old-access', refreshToken: 'old-refresh', idToken: null,
            scope: null, tokenType: null, providerAccountId: profileId, providerEmail: null },
        }) },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn(async (): Promise<never> => { throw new Error('provider offline'); });
    installGlobalFetchMock(fetchMock);
    const coordinator = createRefreshCoordinator({ api, credentials, machineIdProvider: () => 'machine-1',
      activeServerDir: '/tmp/happier-active', baseDir: '/tmp/happier-base', refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000, now: () => now });
    const request = (index: number) => ({ refreshAttemptId: `attempt-${index}`,
      selection: { kind: 'profile' as const, serviceId: 'openai-codex' as const, profileId: `work-${index}` },
      chatgptPlanType: null, forceRefresh: true, expectedCredentialRevision: revision });
    for (let index = 0; index < 260; index += 1) {
      await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge(request(index)))
        .rejects.toThrow('connected_service_credential_refresh_unavailable');
    }
    const requestsBeforeReplay = fetchMock.mock.calls.length;
    await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge(request(0)))
      .rejects.toThrow('connected_service_credential_refresh_unavailable');
    expect(fetchMock.mock.calls.length).toBe(requestsBeforeReplay);
  });

  it('allows a new refresh attempt to retry the same credential revision after the prior attempt rejects', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    const now = 1_000_000;
    let credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    let record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        credentialRevision,
        content: { t: 'plain' as const, v: record },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof record } }) => {
        record = params.content.v;
        credentialRevision = 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1';
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('temporary provider outage'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: 'retried-access',
          refresh_token: 'retried-refresh',
          expires_in: 3600,
        }),
      });
    installGlobalFetchMock(fetchMock);
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });
    const request = {
      selection: { kind: 'profile' as const, serviceId: 'openai-codex' as const, profileId: 'work' },
      chatgptPlanType: 'plus',
      forceRefresh: true,
      expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS' as ConnectedServiceCredentialRevisionV1,
    };

    const first = coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      ...request,
      refreshAttemptId: 'attempt-a',
    });
    await expect(first).rejects.toThrow('connected_service_credential_refresh_unavailable');
    await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      ...request,
      refreshAttemptId: 'attempt-a',
    })).rejects.toThrow('connected_service_credential_refresh_unavailable');

    await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      ...request,
      refreshAttemptId: 'attempt-b',
    })).resolves.toMatchObject({ accessToken: 'retried-access' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects a stale old-revision attempt without waiting for or evicting a newer pending attempt', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    const now = 1_000_000;
    let credentialRevision = 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1';
    let record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'rev3-access', refreshToken: 'rev3-refresh', idToken: 'fixture-id',
        scope: null, tokenType: null, providerAccountId: 'acct', providerEmail: null,
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        credentialRevision,
        content: { t: 'plain' as const, v: record },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof record } }) => {
        record = params.content.v;
        credentialRevision = 'csr_23456789ABCDEFGHJKMNPQRSTV';
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    let releaseProvider!: () => void;
    const providerRelease = new Promise<void>((resolve) => { releaseProvider = resolve; });
    const fetchMock = vi.fn(async () => {
      await providerRelease;
      return {
        ok: true,
        json: async () => ({ access_token: 'rev4-access', refresh_token: 'rev4-refresh', expires_in: 3600 }),
      };
    });
    installGlobalFetchMock(fetchMock);
    const coordinator = createRefreshCoordinator({
      api, credentials, machineIdProvider: () => 'machine-1', activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base', refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: () => now,
    });
    const selection = { kind: 'profile' as const, serviceId: 'openai-codex' as const, profileId: 'work' };
    const current = coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      refreshAttemptId: 'rev3-attempt', selection, chatgptPlanType: 'plus', forceRefresh: true,
      expectedCredentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const stale = coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      refreshAttemptId: 'rev1-attempt', selection, chatgptPlanType: 'plus', forceRefresh: true,
      expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    });

    await expect(Promise.race([
      stale.then(() => 'resolved', () => 'rejected'),
      new Promise<'still_pending'>((resolve) => setTimeout(() => resolve('still_pending'), 20)),
    ])).resolves.toBe('rejected');
    releaseProvider();
    await expect(current).resolves.toMatchObject({ accessToken: 'rev4-access' });
    await expect(stale).rejects.toThrow('connected_service_credential_revision_mismatch');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('keeps a newer fulfilled settlement adoptable after a stale old-revision replay', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    const now = 1_000_000;
    let credentialRevision = 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1';
    let record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex', profileId: 'work', kind: 'oauth', expiresAt: null,
      oauth: {
        accessToken: 'rev3-access', refreshToken: 'rev3-refresh', idToken: 'fixture-id',
        scope: null, tokenType: null, providerAccountId: 'acct', providerEmail: null,
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        credentialRevision,
        content: { t: 'plain' as const, v: record },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof record } }) => {
        record = params.content.v;
        credentialRevision = 'csr_23456789ABCDEFGHJKMNPQRSTV';
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ access_token: 'rev4-access', refresh_token: 'rev4-refresh', expires_in: 3600 }),
    }));
    installGlobalFetchMock(fetchMock);
    const coordinator = createRefreshCoordinator({
      api, credentials, machineIdProvider: () => 'machine-1', activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base', refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: () => now,
    });
    const selection = { kind: 'profile' as const, serviceId: 'openai-codex' as const, profileId: 'work' };
    const currentRequest = {
      refreshAttemptId: 'rev3-attempt', selection, chatgptPlanType: 'plus', forceRefresh: true,
      expectedCredentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1' as ConnectedServiceCredentialRevisionV1,
    };
    const authoritative = await coordinator.refreshOpenAiCodexChatGptTokensForBridge(currentRequest);
    await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      refreshAttemptId: 'rev1-attempt', selection, chatgptPlanType: 'plus', forceRefresh: true,
      expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    })).rejects.toThrow('connected_service_credential_revision_mismatch');

    await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge(currentRequest)).resolves.toEqual(authoritative);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledOnce();
    expect(api.registerConnectedServiceCredentialPlain).toHaveBeenCalledOnce();
  });

  it('adopts a fresh stored Codex access token when a forced retry names a different failed token', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'store-already-rotated-access',
        refreshToken: 'current-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        content: { t: 'plain' as const, v: record },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      refreshAttemptId: 'codex-refresh-attempt-adopt',
      selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'work' },
      chatgptPlanType: 'plus',
      forceRefresh: true,
      failingAccessTokenFingerprint: 'sha256:03235bf9',
      expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    })).resolves.toEqual({
      accessToken: 'store-already-rotated-access',
      chatgptAccountId: 'acct',
      chatgptPlanType: 'plus',
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
  });

  it('rejects a delayed Codex refresh callback authorized by a stale same-profile credential revision', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    const now = 1_000_000;
    const currentCredentialRevision = 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1';
    const staleCredentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'current-rev3-access',
        refreshToken: 'current-rev3-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        credentialRevision: currentCredentialRevision,
        content: { t: 'plain' as const, v: record },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(),
      registerConnectedServiceCredentialPlain: vi.fn(),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      refreshAttemptId: 'codex-refresh-attempt-stale',
      selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'work' },
      chatgptPlanType: 'plus',
      forceRefresh: true,
      expectedCredentialRevision: staleCredentialRevision,
      failingAccessTokenFingerprint: 'sha256:failed',
    })).rejects.toThrow('connected_service_credential_revision_mismatch');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(api.registerConnectedServiceCredentialPlain).not.toHaveBeenCalled();
  });

  it('F6: returns the current Codex access token WITHOUT a rotation when not forced and the token is still valid', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      // Far from expiry (well outside the refresh window) so a non-forced refresh is not needed.
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'current-valid-access',
        refreshToken: 'current-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 3_600_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const result = await coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      refreshAttemptId: 'codex-refresh-attempt-current',
      selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'work' },
      chatgptPlanType: 'plus',
      forceRefresh: false,
      expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    });

    expect(result).toEqual({
      accessToken: 'current-valid-access',
      chatgptAccountId: 'acct',
      chatgptPlanType: 'plus',
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    });
    // No provider call, no lease, no rotation when the current token is still valid.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(api.registerConnectedServiceCredentialSealed).not.toHaveBeenCalled();
  });

  it('fails closed before plaintext credential access when the Account-mode authority is unavailable', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-plain-fallback-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-plain-fallback-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };

    const now = 1_000_000;
    let record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => {
        throw new Error('mode probe failed');
      }),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof record } }) => {
        record = params.content.v;
      }),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        id_token: 'new-id',
        expires_in: 3600,
      }),
    }));
    installGlobalFetchMock(fetchMock);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-plain-fallback',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    coordinator.registerSpawnTarget({
      pid: 456,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-plain-fallback',
    });

    await expect(coordinator.tickOnce()).rejects.toThrow(
      'Connected services refresh tick failed',
    );

    const typedApi = api as unknown as {
      getConnectedServiceCredentialPlain: ReturnType<typeof vi.fn>;
      getConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
      registerConnectedServiceCredentialPlain: ReturnType<typeof vi.fn>;
      registerConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
    };
    expect(typedApi.getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    expect(typedApi.getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(typedApi.registerConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    expect(typedApi.registerConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails closed before sealed credential access when the Account-mode authority is unavailable', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-sealed-fallback-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-sealed-fallback-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => {
        throw new Error('mode probe failed');
      }),
      getConnectedServiceCredentialPlain: vi.fn(async () => {
        throw new Error('plain read failed');
      }),
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        id_token: 'new-id',
        expires_in: 3600,
      }),
    }));
    installGlobalFetchMock(fetchMock);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-sealed-fallback',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    coordinator.registerSpawnTarget({
      pid: 789,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-sealed-fallback',
    });

    await expect(coordinator.tickOnce()).rejects.toThrow(
      'Connected services refresh tick failed',
    );

    const typedApi = api as unknown as {
      getConnectedServiceCredentialPlain: ReturnType<typeof vi.fn>;
      getConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
      registerConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
    };
    expect(typedApi.getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    expect(typedApi.getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(typedApi.registerConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('invokes onAuthUpdated callback with affected targets after refresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

	    const api = {
	      getConnectedServiceCredentialSealed: vi.fn(async () => ({
	        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
	        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
	      })),
	      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
	      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
	        sealedCiphertext = params.sealed.ciphertext;
	      }),
	    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

	    const fetchMock = vi.fn(async () => ({
	      ok: true,
	      json: async () => ({
	        access_token: 'new-access',
	        refresh_token: 'new-refresh',
	        id_token: 'new-id',
	        expires_in: 3600,
	      }),
	    }));
    installGlobalFetchMock(fetchMock);

    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
    });

    await coordinator.tickOnce();
    await vi.waitFor(() => expect(onAuthUpdated).toHaveBeenCalled());

    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      binding: { serviceId: 'openai-codex', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 123, agentId: 'codex' })],
    }));
  });

  it('keeps qualified scheduled refresh free of daemon-side Claude credential materialization', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-external-update-blocked-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-external-update-blocked-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'narrow-access',
        refreshToken: 'narrow-refresh',
        idToken: 'fixture-id',
        scope: 'user:inference',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: null,
          providerAccountId: 'acct',
          expiresAt: now + 30_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-narrow-access',
        refresh_token: 'new-narrow-refresh',
        expires_in: 3600,
      }),
    }));
    installGlobalFetchMock(fetchMock);

    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude',
    });

    await expect(coordinator.tickOnce()).resolves.toEqual({ nextAutomaticRunAfterMs: 3_540_000 });
    await vi.waitFor(() => expect(updateConnectedServiceCredentialHealth).toHaveBeenCalled());

    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      binding: { serviceId: 'claude-subscription', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 123, agentId: 'claude' })],
    }));
    expect(updateConnectedServiceCredentialHealth).toHaveBeenLastCalledWith(expect.objectContaining({
      serviceId: 'claude-subscription',
      profileId: 'work',
      expectedCredentialRevision: expect.any(String),
      health: expect.objectContaining({
        v: 1,
        status: 'connected',
        reconnectRequired: false,
      }),
    }));
    const claudeConfigDir = join(
      activeServerDir,
      'daemon',
      'connected-services',
      'homes',
      'claude-subscription',
      'work',
      'claude',
      'claude-config',
    );
    await expect(readFile(join(claudeConfigDir, '.credentials.json'), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' });
    expect(JSON.stringify(updateConnectedServiceCredentialHealth.mock.calls)).not.toContain('narrow-refresh');
  });

  it('rematerializes a stale Claude home when the store credential is still fresh but the home token differs', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-stale-claude-home-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-stale-claude-home-'));
    const materializationKey = 'session-claude-stale-home';
    const materializedRoot = resolveConnectedServiceMaterializedRootDir({
      baseDir,
      agentId: 'claude',
      materializationKey,
    });
    await mkdir(materializedRoot, { recursive: true });
    await writeFile(join(materializedRoot, '.credentials.json'), `${JSON.stringify({
      claudeAiOauth: {
        accessToken: 'old-home-access',
        expiresAt: 1_000_000 + 3_600_000,
        scopes: ['user:inference'],
      },
    })}\n`);

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'fresh-store-access',
        refreshToken: 'fresh-store-refresh',
        idToken: 'fixture-id',
        scope: 'user:inference',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: null,
          providerAccountId: 'acct',
          expiresAt: now + 3_600_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    const events: string[] = [];
    const materializer = vi.fn(async (params: { registerSecretValues?: (values: readonly string[]) => Promise<void> }) => {
      // The owner hands the refreshed home credential to the live Session before writing it.
      await params.registerSecretValues?.(['dummy-refreshed-home-token']);
      events.push('home-written');
      return {
        env: { CLAUDE_CONFIG_DIR: materializedRoot },
        diagnostics: [],
        cleanupOnFailure: true,
        cleanupOnExit: true,
      };
    });
    materializeConnectedServicesForSpawnOverride.mockImplementation((agentId) =>
      agentId === 'claude' ? materializer : undefined,
    );
    getConnectedServiceMaterializedHomeFreshnessOverride.mockImplementation((agentId) =>
      agentId === 'claude'
        ? { isMaterializedHomeStale: vi.fn(async () => true) }
        : undefined,
    );
    // The running Session's runner is a separate process reached over the local channel.
    const registerSessionTranscriptSecrets = vi.fn(async (input: Readonly<{ sessionId: string; values: readonly string[] }>) => {
      events.push(`registered:${input.sessionId}:${input.values.join(',')}`);
    });
    const purposeSnapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
      agentId: 'claude',
      bindings: ConnectedServiceBindingsV2IngressSchema.parse({
        v: 2,
        bindingsByServiceId: {
          'happier.agent.claude/claude-subscription': {
            source: 'connected',
            selection: 'profile',
            profileId: 'work',
          },
        },
      }),
      contributions: getResolvedContributionRegistry(),
    });
    if (!purposeSnapshot) throw new Error('fixture purpose snapshot unavailable');
    const disposePurposeBinding = vi.fn();
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected Account boundary during activation'); };
    const purposeOwner = createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
      selectTarget: unexpected, resolveTarget: unexpected, materializeAccount: unexpected,
      projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
    });
    const activatePurposeBindings = vi.fn((input: Parameters<typeof purposeOwner.activatePurposeBindings>[0]) => {
      const lease = purposeOwner.activatePurposeBindings(input);
      return { ...lease, dispose() { lease.dispose(); disposePurposeBinding(); } };
    });
    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      resolveQualifiedPurposeBindingSnapshot: async () => purposeSnapshot,
      activatePurposeBindings,
      onAuthUpdated,
      registerSessionTranscriptSecrets,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey,
      sessionId: 'happy-session-1',
    });

    await coordinator.tickOnce();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    const activatedLease = activatePurposeBindings.mock.results[0]?.value;
    if (!activatedLease) throw new Error('Expected the activated purpose lease');
    expect(materializer).toHaveBeenCalledWith(expect.objectContaining({
      rootDir: expect.any(String),
      recordsByServiceId: expect.any(Map),
      exactPurposeBindingSubjectId: activatedLease.subjectId,
    }));
    expect(activatePurposeBindings).toHaveBeenCalledWith(expect.objectContaining({
      subject: expect.objectContaining({
        kind: 'operation',
        sessionId: 'happy-session-1',
      }),
      purposes: purposeSnapshot.purposes,
      bindings: purposeSnapshot.bindings,
    }));
    expect(disposePurposeBinding).toHaveBeenCalledTimes(1);
    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      binding: { serviceId: 'claude-subscription', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 123, agentId: 'claude' })],
    }));
    expect(events).toEqual(['registered:happy-session-1:dummy-refreshed-home-token', 'home-written']);
  });

  async function buildClaudeGroupHomeOwnershipHarness() {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-group-home-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-group-home-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-source-group-home-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const buildProfileRecord = (profileId: string, accessToken: string) => buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId,
      kind: 'oauth',
      expiresAt: now + 60 * 60_000,
      oauth: {
        accessToken,
        refreshToken: `${profileId}-refresh`,
        idToken: 'fixture-id',
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: `acct-${profileId}`,
        providerEmail: `${profileId}@example.test`,
      },
    });
    const sealedByProfileId = new Map<string, string>([
      ['workA', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: buildProfileRecord('workA', 'active-access'),
        randomBytes: (length) => randomBytes(length),
      })],
      ['workB', sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: buildProfileRecord('workB', 'member-access'),
        randomBytes: (length) => randomBytes(length),
      })],
    ]);
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async (input: { profileId: string }) => {
        const ciphertext = sealedByProfileId.get(input.profileId);
        if (!ciphertext) return null;
        return {
          sealed: { format: 'account_scoped_v1' as const, ciphertext },
          metadata: {
            kind: 'oauth',
            providerEmail: `${input.profileId}@example.test`,
            providerAccountId: `acct-${input.profileId}`,
            expiresAt: now + 60 * 60_000,
          },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('store refresh should not run');
    }) as unknown as typeof fetch);

    const readGroup = vi.fn(async (): Promise<QualifiedConnectedAccountGroupV4> => ({
      v: 1,
      ref: {
        service: {
          pluginId: 'happier.agent.claude',
          localId: 'claude-subscription',
        },
        groupId: 'pool',
      },
      incarnation: 'qualified-group-row-pool',
      displayName: 'Pool',
      policy: {
        ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
        autoSwitch: false,
      },
      activeConnectedAccountId: 'workA',
      generation: 4,
      runtimeStateRevision: 0,
      state: {},
      createdAt: 1,
      updatedAt: 1,
      members: [{
        v: 1,
        connectedAccountId: 'workA',
        priority: 1,
        enabled: true,
        state: {},
        createdAt: 1,
        updatedAt: 1,
      }],
    }));
    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      processEnv: { HOME: sourceHomeDir },
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4',
        readGroup,
        establishedRuntimeOwner: {
          admitCredentialSeal: vi.fn(),
          invokeWithReceipt: vi.fn(async () => ({
            result: {
              status: 'connected' as const,
              displayName: 'Work A',
              scopes: [],
            },
            basis: {
              credentialRevision: 'csr_abcdefghijklmnopqrstuv',
              credentialConfigurationRevision: null,
              isCurrent: () => true,
            },
          })),
        },
        mutateCredentialHealth: vi.fn(async () => ({
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          configurationRevision: null,
        })),
      } as unknown as QualifiedConnectedAccountRefreshRuntime,
      onAuthUpdated,
    });
    const selectionA = {
      kind: 'group' as const,
      serviceId: 'claude-subscription' as const,
      groupId: 'pool',
      activeProfileId: 'workA',
      fallbackProfileId: 'workB',
      generation: 4,
      policy: null,
    };
    coordinator.registerSpawnTarget({
      pid: 127,
      agentId: 'claude',
      sessionId: 'happy-group-a',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'pool',
            profileId: 'workA',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([selectionA]),
      },
      materializationKey: 'session-claude-group-a',
    });
    const selectionB = {
      kind: 'group' as const,
      serviceId: 'claude-subscription' as const,
      groupId: 'pool',
      activeProfileId: 'workB',
      fallbackProfileId: 'workA',
      generation: 3,
      policy: null,
    };
    coordinator.registerSpawnTarget({
      pid: 128,
      agentId: 'claude',
      sessionId: 'happy-group-b',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'pool',
            profileId: 'workB',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([selectionB]),
      },
      materializationKey: 'session-claude-group-b',
    });

    const groupConfigDir = join(resolveConnectedServiceGroupHomeDir({
      activeServerDir,
      serviceId: 'claude-subscription',
      groupId: 'pool',
      agentId: 'claude',
    }), 'claude-config');

    return { coordinator, onAuthUpdated, groupConfigDir, now, readGroup };
  }

  it('keeps a shared Claude group home stable across divergent-snapshot member sessions', async () => {
    const harness = await buildClaudeGroupHomeOwnershipHarness();
    await writeClaudeCodeCredentialsFile({
      claudeConfigDir: harness.groupConfigDir,
      payload: {
        claudeAiOauth: {
          accessToken: 'active-access',
          expiresAt: harness.now + 60 * 60_000,
          scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
        },
      },
    });

    await harness.coordinator.tickOnce();
    await harness.coordinator.tickOnce();

    const credential = JSON.parse(await readFile(join(harness.groupConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('active-access');
    expect(harness.onAuthUpdated).not.toHaveBeenCalled();
  });

  it('fails closed when canonical Claude group state is unreadable during stale-home repair', async () => {
    const harness = await buildClaudeGroupHomeOwnershipHarness();
    harness.readGroup.mockRejectedValue(new Error('group reader unavailable'));
    await writeClaudeCodeCredentialsFile({
      claudeConfigDir: harness.groupConfigDir,
      payload: {
        claudeAiOauth: {
          accessToken: 'dead-old-access',
          expiresAt: harness.now + 60 * 60_000,
          scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
        },
      },
    });

    await harness.coordinator.tickOnce();

    const credential = JSON.parse(await readFile(join(harness.groupConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('dead-old-access');
    expect(harness.onAuthUpdated).not.toHaveBeenCalled();
  });

  it('uses provider-owned materialized-home freshness checks instead of daemon service-specific logic', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-contributed-stale-home-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-contributed-stale-home-'));
    const materializationKey = 'session-codex-stale-home';

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'fresh-store-access',
        refreshToken: 'fresh-store-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: null,
          providerAccountId: 'acct',
          expiresAt: now + 3_600_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    const materializer = vi.fn(async () => ({
      env: { CODEX_HOME: join(baseDir, 'materialized') },
      diagnostics: [],
      cleanupOnFailure: true,
      cleanupOnExit: true,
    }));
    const isMaterializedHomeStale = vi.fn(async () => true);
    materializeConnectedServicesForSpawnOverride.mockImplementation((agentId) =>
      agentId === 'codex' ? materializer : undefined,
    );
    getConnectedServiceMaterializedHomeFreshnessOverride.mockImplementation((agentId) =>
      agentId === 'codex'
        ? { isMaterializedHomeStale }
        : undefined,
    );
    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey,
      sessionId: 'happy-session-1',
    });

    await coordinator.tickOnce();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(isMaterializedHomeStale).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      materializedRootDir: await readRegistryCatalogHook(pluginLease.registry, 'codex', entry =>
        resolveConnectedServiceMaterializedHomeRoot('codex', { activeServerDir,
          serviceId: 'openai-codex', profileId: 'work' }, entry)),
      record: expect.objectContaining({
        kind: 'oauth',
        oauth: expect.objectContaining({ accessToken: 'fresh-store-access' }),
      }),
      now,
      refreshWindowMs: 60_000,
    });
    expect(materializer).toHaveBeenCalledWith(expect.objectContaining({
      rootDir: expect.any(String),
      recordsByServiceId: expect.any(Map),
    }));
    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      binding: { serviceId: 'openai-codex', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 123, agentId: 'codex' })],
    }));
  });

  it('repairs a stale materialized home once during spawn preflight when the store credential is fresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-preflight-stale-home-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-preflight-stale-home-'));
    const materializationKey = 'session-codex-preflight-stale-home';

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'fresh-store-access',
        refreshToken: 'fresh-store-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: null,
          providerAccountId: 'acct',
          expiresAt: now + 3_600_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    vi.stubGlobal('fetch', vi.fn() as unknown as typeof fetch);
    const materializer = vi.fn(async () => ({
      env: { CODEX_HOME: join(baseDir, 'materialized') },
      diagnostics: [],
      cleanupOnFailure: true,
      cleanupOnExit: true,
    }));
    materializeConnectedServicesForSpawnOverride.mockImplementation((agentId) =>
      agentId === 'codex' ? materializer : undefined,
    );
    getConnectedServiceMaterializedHomeFreshnessOverride.mockImplementation((agentId) =>
      agentId === 'codex'
        ? { isMaterializedHomeStale: vi.fn(async () => true) }
        : undefined,
    );
    getConnectedServiceMaterializedHomeFreshnessOverride.mockImplementation((agentId) =>
      agentId === 'codex'
        ? { isMaterializedHomeStale: vi.fn(async () => true) }
        : undefined,
    );
    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });
    coordinator.registerSpawnTarget({
      pid: 124,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey,
      sessionId: 'happy-session-preflight',
    });

    const result = await coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    });

    expect(result.status).toBe('not_needed');
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(materializer).toHaveBeenCalledTimes(1);
    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      binding: { serviceId: 'openai-codex', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 124, agentId: 'codex' })],
    }));
  });

  it('fails closed when a tracked target names a service outside its qualified Agent purposes', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-external-update-multi-blocked-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-external-update-multi-blocked-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
    const legacySecret = credentials.encryption.secret;

    const now = 1_000_000;
    const codexRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'codex-access',
        refreshToken: 'codex-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'codex-acct',
        providerEmail: null,
      },
    });
    const claudeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'claude-work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'claude-narrow-access',
        refreshToken: 'claude-narrow-refresh',
        idToken: 'fixture-id',
        scope: 'user:inference',
        tokenType: 'Bearer',
        providerAccountId: 'claude-acct',
        providerEmail: null,
      },
    });
    const seal = (payload: typeof codexRecord | typeof claudeRecord) => sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacySecret },
      payload,
      randomBytes: (length) => randomBytes(length),
    });
    const ciphertextByKey = new Map([
      ['openai-codex/work', seal(codexRecord)],
      ['claude-subscription/claude-work', seal(claudeRecord)],
    ]);
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string; profileId: string }) => {
        const ciphertext = ciphertextByKey.get(`${params.serviceId}/${params.profileId}`);
        if (!ciphertext) return null;
        const record = params.serviceId === 'openai-codex' ? codexRecord : claudeRecord;
        return {
          sealed: { format: 'account_scoped_v1' as const, ciphertext },
          metadata: {
            kind: 'oauth',
            providerEmail: null,
            providerAccountId: record.kind === 'oauth' ? record.oauth.providerAccountId : null,
            expiresAt: record.expiresAt,
          },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-codex-access',
        refresh_token: 'new-codex-refresh',
        expires_in: 3600,
      }),
    }));
    installGlobalFetchMock(fetchMock);

    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', profileId: 'work' },
          'claude-subscription': { source: 'connected', profileId: 'claude-work' },
        },
      },
      materializationKey: 'session-claude',
    });

    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      await coordinator.tickOnce();
      await vi.waitFor(() => expect(updateConnectedServiceCredentialHealth).toHaveBeenCalled());
    } finally {
      warn.mockRestore();
    }

    expect(onAuthUpdated).not.toHaveBeenCalled();
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'work',
      expectedCredentialRevision: (await api.getConnectedServiceCredentialSealed({ serviceId: 'openai-codex', profileId: 'work' }))?.credentialRevision,
      health: expect.objectContaining({
        v: 1,
        status: 'refresh_failed_retryable',
        reconnectRequired: false,
        providerErrorCode: 'connected_service_qualified_purpose_authority_unavailable',
      }),
    });
    expect(JSON.stringify(updateConnectedServiceCredentialHealth.mock.calls)).not.toContain('claude-narrow-refresh');
  });

  it('preserves tracked V4 group selections when a fresh record rematerializes an active spawn target', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const primaryRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'old-primary-access',
        refreshToken: 'old-primary-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedPrimaryCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: primaryRecord,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async (params: { profileId: string }) => (
        params.profileId === 'primary'
          ? {
            sealed: { format: 'account_scoped_v1', ciphertext: sealedPrimaryCiphertext },
            metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 3_600_000 },
          }
          : null
      )),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedPrimaryCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const materializer = vi.fn(async (
      params: Parameters<typeof materializeConnectedServicesForSpawn>[0] & Readonly<{ rootDir: string }>,
    ) => ({
      env: { CODEX_HOME: params.rootDir },
      diagnostics: [],
      cleanupOnFailure: null,
      cleanupOnExit: null,
    }));
    materializeConnectedServicesForSpawnOverride.mockImplementation((agentId) =>
      agentId === 'codex' ? materializer : undefined,
    );
    getConnectedServiceMaterializedHomeFreshnessOverride.mockImplementation((agentId) =>
      agentId === 'codex'
        ? { isMaterializedHomeStale: vi.fn(async () => true) }
        : undefined,
    );

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-primary-access',
        refresh_token: 'new-primary-refresh',
        id_token: 'new-primary-id',
        expires_in: 3600,
      }),
    }));
    installGlobalFetchMock(fetchMock);

    const readGroup = vi.fn(async (): Promise<QualifiedConnectedAccountGroupV4> => ({
      v: 1,
      ref: {
        service: {
          pluginId: 'happier.agent.codex',
          localId: 'openai-codex',
        },
        groupId: 'team',
      },
      incarnation: 'qualified-group-row-team',
      displayName: 'Team',
      policy: {
        ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
        autoSwitch: false,
      },
      activeConnectedAccountId: 'primary',
      generation: 2,
      runtimeStateRevision: 0,
      state: {},
      createdAt: 1,
      updatedAt: 1,
      members: [{
        v: 1,
        connectedAccountId: 'primary',
        priority: 1,
        enabled: true,
        state: {},
        createdAt: 1,
        updatedAt: 1,
      }],
    }));
    const qualifiedStatusRevision = 'csr_abcdefghijklmnopqrstuv';

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4',
        readGroup,
        establishedRuntimeOwner: {
          admitCredentialSeal: vi.fn(),
          invokeWithReceipt: vi.fn(async () => ({
            result: { status: 'connected' as const, displayName: 'primary', scopes: [] },
            basis: {
              credentialRevision: qualifiedStatusRevision,
              credentialConfigurationRevision: null,
              isCurrent: () => true,
            },
          })),
        },
        mutateCredentialHealth: vi.fn(async () => ({
          credentialRevision: qualifiedStatusRevision,
          configurationRevision: null,
        })),
      } as unknown as QualifiedConnectedAccountRefreshRuntime,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
            profileId: 'backup',
          },
        },
      },
      connectedServiceSelectionsEnvRaw: JSON.stringify([
        {
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'team',
          activeProfileId: 'primary',
          fallbackProfileId: 'backup',
          generation: 2,
          policy: null,
        },
      ]),
      materializationKey: 'session-1',
    });

    await coordinator.tickOnce();

    expect(materializer).toHaveBeenCalledTimes(1);
    const selection = materializer.mock.calls[0]?.[0].selectionsByServiceId?.get('happier.agent.codex/openai-codex');
    expect(selection).toMatchObject({
      kind: 'group',
      groupId: 'team',
      activeProfileId: 'primary',
      generation: 2,
    });
    expect(selection).not.toHaveProperty('record');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('classifies invalid refresh tokens during spawn preflight refresh', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'invalid-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      text: async () => JSON.stringify({ error: 'invalid_grant', refresh_token: 'secret-refresh-token' }),
    }));
    installGlobalFetchMock(fetchMock);

    const onCredentialHealthNotification = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onCredentialHealthNotification,
    } as unknown as ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]);

    const preflight = coordinator as unknown as Readonly<{
      refreshConnectedServiceCredentialForSpawnPreflight?: (params: Readonly<{
        serviceId: 'openai-codex';
        profileId: string;
      }>) => Promise<Readonly<{
        status: string;
        diagnostic: Readonly<{ category?: string }>;
      }>>;
    }>;
    expect(preflight.refreshConnectedServiceCredentialForSpawnPreflight).toEqual(expect.any(Function));

    const targetRegistration = {
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'materialization-identity-1',
      sessionId: 'happy-session-1',
    } as Parameters<ConnectedServiceRefreshCoordinator['registerSpawnTarget']>[0] & {
      sessionId: string;
    };
    coordinator.registerSpawnTarget(targetRegistration);

    const result = await preflight.refreshConnectedServiceCredentialForSpawnPreflight!({
      serviceId: 'openai-codex',
      profileId: 'work',
    });

    expect(result.status).toBe('blocked_by_credential_health');
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'work',
      expectedCredentialRevision: expect.any(String),
      health: expect.objectContaining({
        status: 'needs_reauth',
        reconnectRequired: true,
        providerErrorCode: 'invalid_grant',
      }),
    });
    expect(onCredentialHealthNotification).toHaveBeenCalledWith(expect.objectContaining({
      diagnostic: expect.objectContaining({
        status: 'blocked_by_credential_health',
        providerErrorCode: 'invalid_grant',
      }),
      healthStatus: 'reconnect_required',
      affectedTargets: [expect.objectContaining({ pid: 123, sessionId: 'happy-session-1' })],
    }));
    expect(JSON.stringify(onCredentialHealthNotification.mock.calls)).not.toContain('secret-refresh-token');
  });

  it('tells the person once when a renewed sign-in cannot be handed to a running Session', async () => {
    const { ConnectedServiceMaterializationBlockedError } = await import('../materialize/materializeConnectedServicesForSpawn');
    const onCredentialHealthNotification = vi.fn(async () => {});
    const { coordinator, api } = createNeedsReauthRefreshHarness({ expiresAt: 1_030_000, onCredentialHealthNotification });
    // The Home keeps what is written, so a later step reads the refusal an earlier one stored.
    vi.mocked(api.updateConnectedServiceCredentialHealth).mockImplementation(async ({ health }) => {
      qualifiedCredentialBoundaryHealth.set(api, health);
    });
    materializeConnectedServicesForSpawnOverride.mockImplementation(() => async () => {
      throw new ConnectedServiceMaterializationBlockedError([{ code: 'synthetic_blocked', providerId: 'codex', severity: 'blocking',
        serviceId: 'openai-codex', reason: 'missing_refresh_token', credentialRefreshFailure: { category: 'missing_refresh_token' } }]);
    });
    for (const [pid, sessionId] of [[124, undefined], [125, 'happy-session-1']] as const) coordinator.registerSpawnTarget({
      pid, agentId: 'codex', materializationKey: `materialization-${pid}`, ...(sessionId ? { sessionId } : {}),
      connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } } },
    });

    await expect(coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'openai-codex', profileId: 'work', sessionId: 'happy-session-1',
    })).resolves.toMatchObject({ status: 'refresh_failed' });

    expect(qualifiedCredentialBoundaryHealth.get(api)).toMatchObject({ status: 'needs_reauth' });
    // The real Session comes first: it is the one the notification opens.
    expect(onCredentialHealthNotification).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      healthStatus: 'reconnect_required',
      diagnostic: expect.objectContaining({ profileId: 'work', category: 'missing_refresh_token', providerErrorCode: 'synthetic_blocked' }),
      affectedTargets: [expect.objectContaining({ sessionId: 'happy-session-1' }), expect.objectContaining({ pid: 124 })],
    }));
  });

  it('tells the person once while the same refresh failure repeats', async () => {
    const onCredentialHealthNotification = vi.fn(async () => {});
    const { coordinator, api, fetchMock } = createNeedsReauthRefreshHarness({ expiresAt: 1_030_000, onCredentialHealthNotification });
    fetchMock.mockImplementation(async () => ({
      ok: false, status: 503, statusText: 'Unavailable', text: async () => '{}',
    }));
    const fail = () => coordinator.refreshConnectedServiceCredentialForQuota({ serviceId: 'openai-codex', profileId: 'work', force: true });

    await fail();
    expect(onCredentialHealthNotification).toHaveBeenCalledOnce();
    const written = vi.mocked(api.updateConnectedServiceCredentialHealth).mock.lastCall?.[0].health;
    expect(written).toMatchObject({ status: 'refresh_failed_retryable' });

    qualifiedCredentialBoundaryHealth.set(api, written!);
    const attempts = fetchMock.mock.calls.length;
    await fail();
    expect(fetchMock.mock.calls.length).toBeGreaterThan(attempts);
    expect(onCredentialHealthNotification).toHaveBeenCalledOnce();

    qualifiedCredentialBoundaryHealth.set(api, { v: 1, status: 'connected', reconnectRequired: false });
    await fail();
    expect(onCredentialHealthNotification).toHaveBeenCalledTimes(2);
  });

  it('revision-guards final rejected refresh health against a superseding credential', async () => {
    installGlobalFetchMock(vi.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: 'invalid_grant' }),
    })));
    const now = 1_000_000;
    const leasedRevision = 'csr_abcdefghijklmnopqrstuv';
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(17) },
    };
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now - 1,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'valid-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {
      throw new AxiosError('credential revision mismatch', 'ERR_BAD_REQUEST', undefined, undefined, {
        status: 409,
        statusText: 'Conflict',
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: { error: 'revision_mismatch' },
      });
    });
    const onCredentialHealthNotification = vi.fn(async () => {});
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        credentialRevision: leasedRevision,
        content: { t: 'plain' as const, v: record },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({
        acquired: true,
        leaseUntil: now + 60_000,
        ownerId: 'machine-1:daemon-a',
        credentialRevision: leasedRevision,
      })),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onCredentialHealthNotification,
    });

    const result = await coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    });

    expect(result.status).toBe('lease_not_acquired');
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledOnce();
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
      expectedCredentialRevision: leasedRevision,
      health: expect.objectContaining({
        status: 'needs_reauth',
        reconnectRequired: true,
        providerErrorCode: 'invalid_grant',
      }),
    }));
    expect(onCredentialHealthNotification).not.toHaveBeenCalled();
  });

  it('warns with a redacted diagnostic when credential health notification dispatch fails', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const { coordinator, api, fetchMock } = createNeedsReauthRefreshHarness({
      expiresAt: 1_030_000,
      onCredentialHealthNotification: vi.fn(async () => {
        throw new Error('notify failed Authorization: Bearer NOTIFY_SECRET');
      }),
    });
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Server Error',
      text: async () => JSON.stringify({ error: 'invalid_grant' }),
    });

    await expect(coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    })).resolves.toEqual(expect.objectContaining({
      status: 'refresh_failed',
    }));

    expect(warnSpy).toHaveBeenCalledWith(
      '[DAEMON RUN] Failed to dispatch connected-service credential health notification',
      expect.objectContaining({
        serviceId: 'openai-codex',
        status: 'refresh_failed',
        category: 'unknown',
      }),
    );
    expect(warnSpy.mock.calls.at(-1)?.[1]).not.toHaveProperty('profileId');
    expect(JSON.stringify(warnSpy.mock.calls.at(-1)?.[1])).not.toContain('NOTIFY_SECRET');
  });

  it('uses current qualified credential status instead of stale scalar cached health before the expiry shortcut', async () => {
    const { coordinator, api, fetchMock } = createNeedsReauthRefreshHarness({
      expiresAt: 1_000_000 + 10 * 60_000,
    });

    const result = await coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    });

    expect(result.status).toBe('not_needed');
    expect(result.diagnostic).toMatchObject({
      reason: 'spawn_preflight',
      expiresAt: 1_000_000 + 10 * 60_000,
    });
    expect(result.diagnostic.category).toBeUndefined();
    expect(api.listConnectedServiceProfiles).not.toHaveBeenCalled();
    expect(api.updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('redacts current qualified status health-settlement failures before refresh', async () => {
    const { coordinator, api } = createNeedsReauthRefreshHarness({
      expiresAt: 1_000_000 + 10 * 60_000,
    });
    qualifiedCredentialBoundaryHealth.set(api, { v: 1, status: 'refresh_failed_retryable', reconnectRequired: false });
    vi.mocked(api.updateConnectedServiceCredentialHealth).mockRejectedValueOnce(
      new AxiosError('Request failed with Authorization: Bearer MESSAGE_SECRET', 'ERR_BAD_RESPONSE', {
        method: 'get',
        url: 'https://api.example.test/v4/connect/qualified/credential/health?token=QUERY_SECRET',
        headers: new AxiosHeaders({ Authorization: 'Bearer HEADER_SECRET' }),
        data: { access_token: 'BODY_SECRET' },
      }),
    );
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    await expect(coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    })).resolves.toEqual(expect.objectContaining({ status: 'refresh_failed',
      diagnostic: expect.objectContaining({ statusProbeFailure: 'unavailable' }) }));

    const payload = JSON.stringify(warnSpy.mock.calls.at(-1)?.[1]);
    expect(payload).toContain('ERR_BAD_RESPONSE');
    expect(payload).not.toContain('https://api.example.test');
    expect(payload).not.toContain('MESSAGE_SECRET');
    expect(payload).not.toContain('QUERY_SECRET');
    expect(payload).not.toContain('HEADER_SECRET');
    expect(payload).not.toContain('BODY_SECRET');
    expect(payload).not.toContain('"headers"');
    expect(payload).not.toContain('"data"');
  });

  it('reprobes scheduled reconnect-required credentials through the current credential', async () => {
    const { coordinator, api, fetchMock } = createNeedsReauthRefreshHarness({
      expiresAt: 1_000_000 + 30_000,
    });
    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-health',
    });

    await coordinator.tickOnce();
    await vi.waitFor(() => expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalled());

    expect(api.listConnectedServiceProfiles).not.toHaveBeenCalled();
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledOnce();
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
      expectedCredentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
      health: expect.objectContaining({ status: 'connected', reconnectRequired: false }),
    }));
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('allows one forced quota-bridge reprobe for cached reconnect-required credentials', async () => {
    const { coordinator, api, fetchMock } = createNeedsReauthRefreshHarness({
      expiresAt: 1_000_000 + 10 * 60_000,
    });
    type QuotaRefreshCoordinator = Readonly<{
      refreshConnectedServiceCredentialForQuota?: (input: Readonly<{
        serviceId: 'openai-codex';
        profileId: string;
        force?: boolean;
        expectedCredentialRevision?: ConnectedServiceCredentialRevisionV1;
      }>) => Promise<unknown>;
    }>;
    const quota = coordinator as unknown as QuotaRefreshCoordinator;
    expect(quota.refreshConnectedServiceCredentialForQuota).toEqual(expect.any(Function));

    const refreshed = await quota.refreshConnectedServiceCredentialForQuota!({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
      expectedCredentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
    });
    expect(refreshed, JSON.stringify({
      credentialReadCalls: (
        api.getConnectedServiceCredentialSealed as ReturnType<typeof vi.fn>
      ).mock.calls.length,
      healthReadCalls: api.listConnectedServiceProfiles.mock.calls.length,
      leaseCalls: api.acquireConnectedServiceRefreshLease.mock.calls.length,
      providerCalls: fetchMock.mock.calls.length,
      persistCalls: api.registerConnectedServiceCredentialSealed.mock.calls.length,
    })).toEqual(expect.objectContaining({
      kind: 'oauth',
      oauth: expect.objectContaining({ accessToken: 'new-access' }),
    }));

    expect(api.listConnectedServiceProfiles).not.toHaveBeenCalled();
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledOnce();
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
      expectedCredentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
      health: expect.objectContaining({ status: 'connected', reconnectRequired: false }),
    }));
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fences a stale request-auth quota-bridge revision before provider refresh or store mutation', async () => {
    const { coordinator, api, fetchMock } = createNeedsReauthRefreshHarness({
      expiresAt: 1_000_000 + 10 * 60_000,
    });

    await expect(coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
      expectedCredentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
    })).rejects.toThrow('connected_service_credential_revision_mismatch');

    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.registerConnectedServiceCredentialSealed).not.toHaveBeenCalled();
  });

  it('allows one forced runtime-auth reprobe for cached reconnect-required credentials', async () => {
    const { coordinator, api, fetchMock } = createNeedsReauthRefreshHarness({
      expiresAt: 1_000_000 + 10 * 60_000,
    });
    type RuntimeAuthRefreshCoordinator = Readonly<{
      refreshConnectedServiceCredentialForRuntimeAuthFailure?: (input: Readonly<{
        serviceId: 'openai-codex';
        profileId: string;
      }>) => Promise<ConnectedServiceRefreshResultShape>;
    }>;
    type ConnectedServiceRefreshResultShape = Readonly<{
      status: string;
      diagnostic: Readonly<{
        reason: string;
        category?: string;
        providerErrorCode?: string | null;
      }>;
    }>;
    const runtimeAuth = coordinator as unknown as RuntimeAuthRefreshCoordinator;
    expect(runtimeAuth.refreshConnectedServiceCredentialForRuntimeAuthFailure).toEqual(expect.any(Function));

    const result = await runtimeAuth.refreshConnectedServiceCredentialForRuntimeAuthFailure!({
      serviceId: 'openai-codex',
      profileId: 'work',
    });

    expect(result.status).toBe('refreshed');
    expect(result.diagnostic).toMatchObject({
      reason: 'runtime_auth_failure',
    });
    expect(result.diagnostic.category).toBeUndefined();
    expect(api.listConnectedServiceProfiles).not.toHaveBeenCalled();
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledOnce();
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
      expectedCredentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
      health: expect.objectContaining({ status: 'connected', reconnectRequired: false }),
    }));
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rematerializes active Claude homes after a runtime-auth forced refresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-runtime-auth-remat-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-runtime-auth-remat-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-source-home-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      // Far outside the scheduled refresh window: provider 401 proof must override source expiry.
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 10 * 60_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    installGlobalFetchMock(vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'runtime-access',
        refresh_token: 'runtime-refresh',
        expires_in: 3600,
      }),
    })));

    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      processEnv: { HOME: sourceHomeDir },
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 125,
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude-runtime-refresh',
    });

    const result = await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription',
      profileId: 'work',
    });

    expect(result.status).toBe('refreshed');
    const stableConfigDir = join(
      activeServerDir,
      'daemon',
      'connected-services',
      'homes',
      'claude-subscription',
      'work',
      'claude',
      'claude-config',
    );
    await expect(readFile(join(stableConfigDir, '.credentials.json'), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' });
    expect(onAuthUpdated).toHaveBeenCalledWith({
      binding: { serviceId: 'claude-subscription', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 125, agentId: 'claude' })],
      trigger: 'refresh_triggered_restart',
      executionAuthority: 'runtime_recovery',
    });
  });

  it.each([false, true])('distributes a rotation to registered targets by construction (RR-1, stopAfterCommit=%s)', async (stopAfterCommit) => {
    // A spawn-preflight refresh that ROTATES (the store credential is near expiry) must distribute the
    // fresh token to every already-registered target for the binding — not only when the caller
    // remembers to. This is the 13:27 murder-window shape: a sibling session holding the superseded
    // token after another entry point rotated it. Distribution belongs to the single 'refreshed'
    // completion path, so no rotation entry can leave a materialized target behind.
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-preflight-rotate-distribute-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-preflight-rotate-distribute-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-preflight-rotate-source-home-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      // Within the refresh window: a NON-forced spawn-preflight refresh rotates the single-use token.
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    let loop: ReturnType<typeof startConnectedServiceRefreshLoop> = null;
    let stopping: Promise<void> | undefined;
    let committed!: () => void;
    const credentialCommitted = new Promise<void>(resolve => { committed = resolve; });
    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 30_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
        if (stopAfterCommit) {
          stopping = loop!.stop();
          committed();
        }
      }),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    installGlobalFetchMock(vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'rotated-access',
        refresh_token: 'rotated-refresh',
        expires_in: 3600,
      }),
    })));

    let distributionEntered!: () => void;
    const distributionStarted = new Promise<void>(resolve => { distributionEntered = resolve; });
    let releaseDistribution!: () => void;
    const distributionRelease = new Promise<void>(resolve => { releaseDistribution = resolve; });
    let adopted = false;
    const onAuthUpdated = vi.fn(async () => {
      distributionEntered();
      if (stopAfterCommit) await distributionRelease;
      adopted = true;
    });
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      processEnv: { HOME: sourceHomeDir },
      onAuthUpdated,
    });

    // A sibling session already registered for the same binding — it must receive the rotated token
    // even though the spawn-preflight caller is a DIFFERENT (not-yet-registered) session.
    coordinator.registerSpawnTarget({
      pid: 321,
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude-preflight-sibling',
    });

    if (stopAfterCommit) {
      loop = startConnectedServiceRefreshLoop({ enabled: true, tickMs: 30_000, coordinator,
        runImmediately: true, onTickError: () => {} });
      try {
        await credentialCommitted;
        const first = await Promise.race([
          distributionStarted.then(() => 'distribution'),
          stopping!.then(() => 'stopped'),
        ]);
        expect(first).toBe('distribution');
        let stopped = false;
        void stopping!.then(() => { stopped = true; });
        await Promise.resolve();
        expect(stopped).toBe(false);
        expect(adopted).toBe(false);
        releaseDistribution();
        await stopping;
        expect(adopted).toBe(true);
      } finally {
        releaseDistribution();
        await loop?.stop();
      }
    } else {
      const result = await coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
        serviceId: 'claude-subscription', profileId: 'work',
      });
      expect(result.status).toBe('refreshed');
    }
    const stableConfigDir = join(
      activeServerDir,
      'daemon',
      'connected-services',
      'homes',
      'claude-subscription',
      'work',
      'claude',
      'claude-config',
    );
    await expect(readFile(join(stableConfigDir, '.credentials.json'), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' });
    expect(onAuthUpdated).toHaveBeenCalledWith({
      binding: { serviceId: 'claude-subscription', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 321, agentId: 'claude' })],
      trigger: 'refresh_triggered_restart',
      executionAuthority: 'runtime_recovery',
    });
  });

  it('lets a respawn preflight adopt an already-persisted rotation while its distribution is waiting for that respawn', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-respawn-preflight-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-respawn-preflight-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-respawn-preflight-source-home-'));
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 30_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    installGlobalFetchMock(vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'rotated-access',
        refresh_token: 'rotated-refresh',
        expires_in: 3600,
      }),
    })));

    let releaseDistribution!: () => void;
    const distributionReleased = new Promise<void>((resolve) => {
      releaseDistribution = resolve;
    });
    let observeDistributionStarted!: () => void;
    const distributionStarted = new Promise<void>((resolve) => {
      observeDistributionStarted = resolve;
    });
    const onAuthUpdated = vi.fn(async () => {
      observeDistributionStarted();
      await distributionReleased;
    });
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      processEnv: { HOME: sourceHomeDir },
      onAuthUpdated,
    });
    coordinator.registerSpawnTarget({
      pid: 322,
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude-respawn-preflight-sibling',
    });

    const distributionOwner = coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'claude-subscription',
      profileId: 'work',
    });
    try {
      await distributionStarted;
      let respawnPreflightResult: Awaited<ReturnType<
        typeof coordinator.refreshConnectedServiceCredentialForSpawnPreflight
      >> | null = null;
      void coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
        serviceId: 'claude-subscription',
        profileId: 'work',
      }).then((result) => {
        respawnPreflightResult = result;
      });

      await expect.poll(() => respawnPreflightResult, { timeout: 2_000 }).toMatchObject({
        status: 'refreshed',
        credential: expect.objectContaining({
          oauth: expect.objectContaining({ accessToken: 'rotated-access' }),
        }),
      });
    } finally {
      releaseDistribution();
      await distributionOwner;
    }

    expect(onAuthUpdated).toHaveBeenCalledTimes(1);
  });

  it('does not let daemon qualified rematerialization reinterpret a refreshed Claude credential', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-runtime-auth-remat-blocked-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-runtime-auth-remat-blocked-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-source-home-blocked-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 10 * 60_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    installGlobalFetchMock(vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'runtime-access-without-claude-code',
        refresh_token: 'runtime-refresh',
        scope: 'user:inference user:profile',
        expires_in: 3600,
      }),
    })));

    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      processEnv: { HOME: sourceHomeDir },
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 125,
      agentId: 'claude',
      sessionId: 'sess_1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude-runtime-refresh',
    });

    const result = await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription',
      profileId: 'work',
      sessionId: 'sess_1',
    });

    expect(result).toEqual(expect.objectContaining({
      status: 'refreshed',
      diagnostic: expect.objectContaining({
        serviceId: 'claude-subscription',
        profileId: 'work',
        reason: 'runtime_auth_failure',
        status: 'refreshed',
      }),
    }));
    expect(onAuthUpdated).toHaveBeenCalledWith({
      binding: { serviceId: 'claude-subscription', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 125, agentId: 'claude' })],
      trigger: 'refresh_triggered_restart',
      executionAuthority: 'runtime_recovery',
    });
    expect(updateConnectedServiceCredentialHealth).toHaveBeenLastCalledWith(expect.objectContaining({
      serviceId: 'claude-subscription',
      profileId: 'work',
      expectedCredentialRevision: expect.any(String),
      health: expect.objectContaining({
        v: 1,
        status: 'connected',
        reconnectRequired: false,
      }),
    }));
    const stableConfigDir = join(
      activeServerDir,
      'daemon',
      'connected-services',
      'homes',
      'claude-subscription',
      'work',
      'claude',
      'claude-config',
    );
    await expect(readFile(join(stableConfigDir, '.credentials.json'), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports runtime-auth refresh as failed when the requested live session has no registered rematerialization target', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-runtime-auth-missing-target-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-runtime-auth-missing-target-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 30_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    installGlobalFetchMock(vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 3600,
      }),
    })));

    const onAuthUpdated = vi.fn();
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 125,
      agentId: 'codex',
      sessionId: 'sess_other',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'primary' } },
      },
      materializationKey: 'session-codex-runtime-refresh',
    });

    const result = await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'openai-codex',
      profileId: 'primary',
      sessionId: 'sess_missing',
    });

    expect(result).toEqual(expect.objectContaining({
      status: 'refresh_failed',
      diagnostic: expect.objectContaining({
        serviceId: 'openai-codex',
        profileId: 'primary',
        reason: 'runtime_auth_failure',
        status: 'refresh_failed',
        category: 'unknown',
        providerErrorCode: 'runtime_auth_target_not_registered',
      }),
    }));
    // RR-1: the requested session (sess_missing) has no registered target, so its runtime-auth refresh
    // still reports failure — but the rotation is a single by-construction transaction, so the OTHER
    // registered sibling (sess_other) is rematerialized AND notified. It must not be left holding the
    // superseded token just because a different session's target was absent.
    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      binding: { serviceId: 'openai-codex', profileId: 'primary' },
      affectedTargets: [expect.objectContaining({ pid: 125, sessionId: 'sess_other' })],
      trigger: 'refresh_triggered_restart',
    }));
    expect(updateConnectedServiceCredentialHealth).toHaveBeenLastCalledWith({
      serviceId: 'openai-codex',
      profileId: 'primary',
      expectedCredentialRevision: (await api.getConnectedServiceCredentialSealed({ serviceId: 'openai-codex', profileId: 'primary' }))?.credentialRevision,
      health: expect.objectContaining({
        v: 1,
        status: 'refresh_failed_retryable',
        reconnectRequired: false,
        lastRefreshFailureKind: 'unknown',
        providerErrorCode: 'runtime_auth_target_not_registered',
      }),
    });
  });

  it('continues refreshing other bindings when one binding refresh fails', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const openaiRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'backup-old-access',
        refreshToken: 'backup-old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: null,
        providerEmail: null,
      },
    });

    const sealedByServiceId = new Map<string, string>();
    const credentialKey = (serviceId: string, profileId: string) => `${serviceId}/${profileId}`;
    sealedByServiceId.set(credentialKey('openai-codex', 'work'), sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: openaiRecord,
      randomBytes: (length) => randomBytes(length),
    }));
    sealedByServiceId.set(credentialKey('openai-codex', 'backup'), sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: backupRecord,
      randomBytes: (length) => randomBytes(length),
    }));

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string; profileId: string }) => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedByServiceId.get(credentialKey(params.serviceId, params.profileId))! },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: null, expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string; profileId: string; sealed: { ciphertext: string } }) => {
        sealedByServiceId.set(credentialKey(params.serviceId, params.profileId), params.sealed.ciphertext);
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async (input: any, init?: { body?: unknown }) => {
      const url = String(input);
      const refreshToken = init?.body instanceof URLSearchParams
        ? init.body.get('refresh_token')
        : init?.body instanceof Uint8Array
          ? new URLSearchParams(new TextDecoder().decode(init.body)).get('refresh_token')
          : typeof init?.body === 'string'
            ? new URLSearchParams(init.body).get('refresh_token')
            : null;
      if (url.includes('auth.openai.com') && refreshToken === 'old-refresh') {
        return { ok: false, status: 500, statusText: 'fail', text: async () => 'boom' } as any;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'backup-new-access',
          refresh_token: 'backup-new-refresh',
          expires_in: 3600,
        }),
        text: async () => '',
      } as any;
    });
    installGlobalFetchMock(fetchMock);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    coordinator.registerSpawnTarget({
      pid: 1,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-openai',
    });
    coordinator.registerSpawnTarget({
      pid: 2,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'backup' } },
      },
      materializationKey: 'session-openai-backup',
    });

    await expect(coordinator.tickOnce()).rejects.toThrow();

    // Even though one binding refresh failed, the other binding should still have been refreshed and registered.
    expect(api.registerConnectedServiceCredentialSealed).toHaveBeenCalledWith(expect.objectContaining({
      serviceId: 'openai-codex',
      profileId: 'backup',
    }));
  });

  it('singleflights concurrent refreshes for one credential and uses the daemon owner id for the lease', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-singleflight-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-singleflight-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => {
      await fetchGate;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          expires_in: 3600,
        }),
      } as any;
    });
    installGlobalFetchMock(fetchMock);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const first = coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    });
    const second = coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    releaseFetch();
    const results = await Promise.all([first, second]);

    expect(results.map((result) => result.status)).toEqual(['refreshed', 'refreshed']);
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-1',
      ownerId: 'machine-1:daemon-a',
    }));
    expect(api.registerConnectedServiceCredentialSealed).toHaveBeenCalledTimes(1);
  });

  it('keeps a joining spawn preflight behind completion when the shared result failed to rotate a credential', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-join-failed-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-join-failed-'));
    const now = 1_000_000;
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'current-access',
        refreshToken: 'current-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    let releaseHealthSettlement!: () => void;
    const healthSettlementReleased = new Promise<void>((resolve) => {
      releaseHealthSettlement = resolve;
    });
    let observeHealthSettlementStarted!: () => void;
    const healthSettlementStarted = new Promise<void>((resolve) => {
      observeHealthSettlementStarted = resolve;
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {
        observeHealthSettlementStarted();
        await healthSettlementReleased;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      text: async () => JSON.stringify({ error: 'invalid_grant' }),
    }));
    installGlobalFetchMock(fetchMock);
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const owner = coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    });
    await healthSettlementStarted;
    let joinerSettled = false;
    const joiner = coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    }).then((result) => {
      joinerSettled = true;
      return result;
    });

    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(joinerSettled).toBe(false);
    } finally {
      releaseHealthSettlement();
      await Promise.all([owner, joiner]);
    }
    await expect(Promise.all([owner, joiner])).resolves.toEqual([
      expect.objectContaining({ status: 'blocked_by_credential_health' }),
      expect.objectContaining({ status: 'blocked_by_credential_health' }),
    ]);
    expect(vi.mocked(api.updateConnectedServiceCredentialHealth).mock.calls
      .filter(([input]) => input.health.status === 'needs_reauth')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('re-reads the canonical credential after a two-controller lease handoff and never submits the consumed predecessor', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-two-controller-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-two-controller-'));
    const now = 1_000_000;
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(16) },
    };
    let storedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10_000,
      oauth: {
        accessToken: 'predecessor-access',
        refreshToken: 'predecessor-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    let resolveBothAtLease: () => void = () => {};
    const bothAtLease = new Promise<void>((resolve) => {
      resolveBothAtLease = resolve;
    });
    let leaseEntrants = 0;
    let resolveFirstPersistence: () => void = () => {};
    const firstPersistence = new Promise<void>((resolve) => {
      resolveFirstPersistence = resolve;
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async (_params: unknown) => {});
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        content: { t: 'plain' as const, v: storedRecord },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async (params: { machineId: string }) => {
        leaseEntrants += 1;
        if (leaseEntrants === 2) resolveBothAtLease();
        if (params.machineId === 'machine-a') {
          await bothAtLease;
          return { acquired: true, leaseUntil: now + 60_000 };
        }
        await firstPersistence;
        return { acquired: true, leaseUntil: now + 60_000 };
      }),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof storedRecord } }) => {
        storedRecord = params.content.v;
        resolveFirstPersistence();
      }),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const submittedRefreshTokens: string[] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body;
      const refreshToken = body instanceof URLSearchParams
        ? body.get('refresh_token')
        : body instanceof Uint8Array
          ? new URLSearchParams(new TextDecoder().decode(body)).get('refresh_token')
          : new URLSearchParams(String(body ?? '')).get('refresh_token');
      submittedRefreshTokens.push(refreshToken ?? '');
      if (submittedRefreshTokens.length > 1) {
        return {
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          text: async () => JSON.stringify({ error: 'invalid_grant' }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'rotated-access',
          refresh_token: 'rotated-refresh',
          expires_in: 3600,
        }),
      } as Response;
    });
    installGlobalFetchMock(fetchMock);

    const createCoordinator = (machineId: string) => createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => machineId,
      ownerIdProvider: () => `${machineId}:daemon`,
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });
    const controllerA = createCoordinator('machine-a');
    const controllerB = createCoordinator('machine-b');

    const [resultA, resultB] = await Promise.all([
      controllerA.refreshConnectedServiceCredentialForQuota({
        serviceId: 'openai-codex',
        profileId: 'work',
        force: true,
      }),
      controllerB.refreshConnectedServiceCredentialForQuota({
        serviceId: 'openai-codex',
        profileId: 'work',
        force: true,
      }),
    ]);

    expect(resultA?.oauth?.accessToken).toBe('rotated-access');
    expect(resultB?.oauth?.accessToken).toBe('rotated-access');
    expect(submittedRefreshTokens).toEqual(['predecessor-refresh']);
    expect(api.registerConnectedServiceCredentialPlain).toHaveBeenCalledTimes(1);
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
      expectedCredentialRevision: (await api.getConnectedServiceCredentialPlain({ serviceId: 'openai-codex', profileId: 'work' }))?.credentialRevision,
      health: expect.objectContaining({ status: 'connected', reconnectRequired: false }),
    }));
    for (const [healthUpdate] of updateConnectedServiceCredentialHealth.mock.calls) {
      expect(healthUpdate).toEqual(expect.objectContaining({
        expectedCredentialRevision: expect.any(String),
      }));
    }
  });

  it('does not satisfy a forced refresh from an in-flight non-forced not-needed refresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-force-class-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-force-class-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    let releaseCredentialRead: () => void = () => {};
    const credentialReadReleased = new Promise<void>((resolve) => {
      releaseCredentialRead = resolve;
    });
    let resolveCredentialReadStarted: () => void = () => {};
    const credentialReadStarted = new Promise<void>((resolve) => {
      resolveCredentialReadStarted = resolve;
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => {
        resolveCredentialReadStarted();
        await credentialReadReleased;
        return {
          sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10 * 60_000 },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'forced-access',
        refresh_token: 'forced-refresh',
        expires_in: 3600,
      }),
    } as unknown as Response));
    installGlobalFetchMock(fetchMock);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
    });

    const nonForced = coordinator.tickOnce();
    await credentialReadStarted;
    const forced = coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
    });
    releaseCredentialRead();

    const [, forcedResult] = await Promise.all([nonForced, forced]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(forcedResult?.oauth?.accessToken).toBe('forced-access');
  });

  it.each(['opencode', 'pi'] as const)(
    'preserves the applied %s request-auth purpose during external-credential rematerialization',
    async (agentId) => {
      const baseDir = await mkdtemp(join(tmpdir(), `happier-${agentId}-request-auth-remat-`));
      const activeServerDir = await mkdtemp(join(tmpdir(), `happier-${agentId}-request-auth-server-remat-`));
      const now = 1_000_000;
      const record = buildConnectedServiceCredentialRecord({
        now,
        serviceId: 'openai-codex',
        profileId: 'work',
        kind: 'oauth',
        expiresAt: now + 10 * 60_000,
        oauth: {
          accessToken: 'connected-access',
          refreshToken: 'connected-refresh',
          idToken: 'fixture-id',
          scope: null,
          tokenType: 'Bearer',
          providerAccountId: 'acct',
          providerEmail: null,
        },
      });
      const api = {
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
        getConnectedServiceCredentialPlain: vi.fn(async () => ({
          content: { t: 'plain' as const, v: record },
          revisionSemantics: 'revisioned' as const,
          credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        })),
      } as unknown as ApiClient;
      completeCredentialAuthorityBoundaryFixture(api);
      const contributions = getResolvedContributionRegistry();
      const onAuthUpdated = vi.fn();
      const resolveQualifiedPurposeBindingSnapshot = vi.fn(async (input: Readonly<{
        agentId: CatalogAgentId;
        connectedServicesBindingsRaw: unknown;
      }>) => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
        agentId: input.agentId,
        bindings: ConnectedServiceBindingsV2IngressSchema.parse(
          input.connectedServicesBindingsRaw,
        ),
        contributions,
      }));
      const coordinator = createRefreshCoordinator({
        api,
        credentials: { token: 'happy-token', encryption: null },
        machineIdProvider: () => 'machine-1',
        activeServerDir,
        baseDir,
        refreshWindowMs: 60_000,
        refreshLeaseMs: 30_000,
        now: () => now,
        resolveQualifiedPurposeBindingSnapshot,
        onAuthUpdated,
      });
      const connectedServicesBindingsRaw = {
        v: 1 as const,
        bindingsByServiceId: {
          'happier.agent.codex/openai-codex': {
            source: 'connected' as const,
            selection: 'profile' as const,
            profileId: 'work',
          },
        },
      };
      coordinator.registerSpawnTarget({
        pid: agentId === 'opencode' ? 321 : 322,
        agentId,
        connectedServicesBindingsRaw,
        materializationKey: `session-${agentId}-request-auth-remat`,
      });

      await coordinator.handleExternalCredentialUpdate({
        serviceId: 'openai-codex',
        profileId: 'work',
        credentialPresence: {
          status: 'present',
          credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        },
        executionAuthority: 'fresh_user_action',
      });

      expect(resolveQualifiedPurposeBindingSnapshot).toHaveBeenCalledWith({
        agentId,
        connectedServicesBindingsRaw: { ...connectedServicesBindingsRaw, v: 2 },
      });
      expect(onAuthUpdated).toHaveBeenCalledWith({
        binding: { serviceId: 'openai-codex', profileId: 'work' },
        affectedTargets: [
          expect.objectContaining({ agentId, materializationKey: `session-${agentId}-request-auth-remat` }),
        ],
        trigger: 'reconnect_propagation',
        credentialPresence: {
          status: 'present',
          credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        },
        executionAuthority: 'fresh_user_action',
      });

      onAuthUpdated.mockClear();
      await coordinator.handleExternalCredentialUpdate({
        serviceId: 'openai-codex',
        profileId: 'work',
        credentialPresence: {
          status: 'present',
          credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        },
        executionAuthority: 'passive_projection',
      });

      expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
        binding: { serviceId: 'openai-codex', profileId: 'work' },
        executionAuthority: 'passive_projection',
      }));
    },
  );

  it.each(['missing', 'incomplete', 'valid'] as const)(
    '%s qualified purpose authority controls external-credential rematerialization',
    async (authorityState) => {
      const baseDir = await mkdtemp(join(tmpdir(), `happier-refresh-${authorityState}-purpose-authority-`));
      const activeServerDir = await mkdtemp(join(tmpdir(), `happier-refresh-${authorityState}-purpose-server-`));
      const now = 1_000_000;
      const record = buildConnectedServiceCredentialRecord({
        now,
        serviceId: 'openai-codex',
        profileId: 'work',
        kind: 'oauth',
        expiresAt: now + 10 * 60_000,
        oauth: {
          accessToken: 'connected-access',
          refreshToken: 'connected-refresh',
          idToken: 'fixture-id',
          scope: null,
          tokenType: 'Bearer',
          providerAccountId: 'acct',
          providerEmail: null,
        },
      });
      const api = {
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
        getConnectedServiceCredentialPlain: vi.fn(async () => ({
          content: { t: 'plain' as const, v: record },
          revisionSemantics: 'revisioned' as const,
          credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        })),
      } as unknown as ApiClient;
      const connectedServicesBindingsRaw = {
        v: 1 as const,
        bindingsByServiceId: {
          'happier.agent.codex/openai-codex': {
            source: 'connected' as const,
            selection: 'profile' as const,
            profileId: 'work',
          },
        },
      };
      const contributions = getResolvedContributionRegistry();
      completeCredentialAuthorityBoundaryFixture(api);
      const validSnapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
        agentId: 'codex',
        bindings: ConnectedServiceBindingsV2IngressSchema.parse(connectedServicesBindingsRaw),
        contributions,
      });
      expect(validSnapshot).not.toBeNull();
      const resolveQualifiedPurposeBindingSnapshot = vi.fn(async () => {
        if (authorityState === 'missing') return null;
        if (authorityState === 'incomplete') {
          return {
            purposes: validSnapshot?.purposes ?? Object.freeze([]),
            bindings: Object.freeze([]),
            requestAuthUses: validSnapshot?.requestAuthUses ?? Object.freeze([]),
          };
        }
        return validSnapshot;
      });
      const materializer = vi.fn(async (params: Readonly<{ rootDir: string }>) => ({
        env: { CODEX_HOME: params.rootDir },
        targetMaterializedRoot: params.rootDir,
        cleanupOnFailure: null,
        cleanupOnExit: null,
      }));
      materializeConnectedServicesForSpawnOverride.mockImplementation((agentId) =>
        agentId === 'codex' ? materializer : undefined,
      );
      const onAuthUpdated = vi.fn();
      const coordinator = createRefreshCoordinator({
        api,
        credentials: { token: 'happy-token', encryption: null },
        machineIdProvider: () => 'machine-1',
        activeServerDir,
        baseDir,
        refreshWindowMs: 60_000,
        refreshLeaseMs: 30_000,
        now: () => now,
        resolveQualifiedPurposeBindingSnapshot,
        onAuthUpdated,
      });
      coordinator.registerSpawnTarget({
        pid: 323,
        agentId: 'codex',
        connectedServicesBindingsRaw,
        materializationKey: `session-${authorityState}-purpose-authority`,
      });

      await coordinator.handleExternalCredentialUpdate({
        serviceId: 'openai-codex',
        profileId: 'work',
        credentialPresence: {
          status: 'present',
          credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        },
        executionAuthority: 'fresh_user_action',
      });

      expect(resolveQualifiedPurposeBindingSnapshot).toHaveBeenCalledOnce();
      if (authorityState === 'valid') {
        expect(materializer).toHaveBeenCalledOnce();
        expect(onAuthUpdated).toHaveBeenCalledOnce();
      } else {
        expect(materializer).not.toHaveBeenCalled();
        expect(onAuthUpdated).not.toHaveBeenCalled();
      }
    },
  );

  it('coalesces post-refresh rematerialization and auth-updated restart notification per binding', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-coalesce-remat-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-coalesce-remat-'));

    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'fixture-id',
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return {
        ok: true,
        json: async () => ({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          scope: 'user:inference user:profile user:sessions:claude_code',
          expires_in: 3600,
        }),
      };
    });
    installGlobalFetchMock(fetchMock);

    let materializerCalls = 0;
    let releaseFirstMaterialization: () => void = () => {};
    const firstMaterializationStarted = new Promise<void>((resolve) => {
      materializeConnectedServicesForSpawnOverride.mockImplementation(() => async (params: Readonly<{ rootDir: string }>) => {
        materializerCalls += 1;
        const callNumber = materializerCalls;
        await mkdir(params.rootDir, { recursive: true });
        if (callNumber === 1) {
          resolve();
          await new Promise<void>((release) => {
            releaseFirstMaterialization = release;
          });
        }
        await writeFile(join(params.rootDir, 'materialized.txt'), `${callNumber}\n`, 'utf8');
        return {
          env: { MATERIALIZED_ROOT: params.rootDir },
          targetMaterializedRoot: params.rootDir,
          cleanupOnFailure: null,
          cleanupOnExit: null,
        };
      });
    });
    let releaseAuthNotification: () => void = () => {};
    const authNotificationReleased = new Promise<void>((resolve) => {
      releaseAuthNotification = resolve;
    });
    const onAuthUpdated = vi.fn(async () => {
      await authNotificationReleased;
    });
    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'claude',
      sessionId: 'sess_1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude-refresh-race',
    });

    const scheduled = coordinator.tickOnce();
    const forced = coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription',
      profileId: 'work',
      sessionId: 'sess_1',
    });

    await firstMaterializationStarted;
    await new Promise((resolve) => setTimeout(resolve, 25));
    releaseFirstMaterialization();
    await vi.waitFor(() => expect(onAuthUpdated).toHaveBeenCalledTimes(1));
    releaseAuthNotification();

    const [, forcedResult] = await Promise.all([scheduled, forced]);

    expect(forcedResult.status).toBe('refreshed');
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    // Status is local. The real Claude token exchange performs one profile
    // enrichment because this boundary response omits organization metadata.
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'GET').map(([request]) => String(request)))
      .toEqual(['https://api.anthropic.com/api/oauth/profile']);
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(materializerCalls).toBe(1);
    expect(onAuthUpdated).toHaveBeenCalledTimes(1);
  });
});

describe('ConnectedServiceRefreshCoordinator Claude subscription bridge', () => {
  it('returns a setup-token credential as-is without refreshing (access-only, no rotation)', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    };
    const now = 2_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'setup',
      kind: 'token',
      token: { token: 'sk-ant-oat01-setup-secret', providerAccountId: 'anthropic-acct', providerEmail: null },
    });

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-claude-setup',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    await expect(coordinator.refreshClaudeSubscriptionTokensForBridge({
      selection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'setup' },
      expectedCredentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
    })).rejects.toThrow('connected_service_credential_revision_mismatch');
    expect(fetchMock).not.toHaveBeenCalled();

    const result = await coordinator.refreshClaudeSubscriptionTokensForBridge({
      selection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'setup' },
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
    });

    expect(result).toEqual({
      accessToken: 'sk-ant-oat01-setup-secret',
      anthropicAccountId: 'anthropic-acct',
      expiresAt: null,
    });
    // Setup-tokens are non-rotating: no refresh request is made.
    expect(fetchMock).not.toHaveBeenCalled();
    // Access-only response carries no refresh token.
    expect(result).not.toHaveProperty('refreshToken');
  });

  it('refreshes an OAuth credential and returns the rotated access token only (refresh stays in the store)', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) },
    };
    const now = 2_000_000;
    let record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'oauth',
      kind: 'oauth',
      expiresAt: now + 1_000,
      oauth: {
        accessToken: 'old-claude-access',
        refreshToken: 'old-claude-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'claude-acct',
        providerEmail: null,
      },
    });

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'rotated-claude-access',
        refresh_token: 'rotated-claude-refresh',
        expires_in: 3600,
      }),
    }));
    installGlobalFetchMock(fetchMock);

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof record } }) => {
        record = params.content.v;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-claude-oauth',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const result = await coordinator.refreshClaudeSubscriptionTokensForBridge({
      selection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'oauth' },
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
    });

    expect(result.accessToken).toBe('rotated-claude-access');
    expect(result.anthropicAccountId).toBe('claude-acct');
    // No refresh token in the bridge response.
    expect(result).not.toHaveProperty('refreshToken');
    expect(JSON.stringify(result)).not.toContain('rotated-claude-refresh');
    expect(JSON.stringify(result)).not.toContain('old-claude-refresh');
    // The rotated refresh token is persisted in the store (never returned).
    expect(api.registerConnectedServiceCredentialPlain).toHaveBeenCalledTimes(1);
    expect(record.oauth?.refreshToken).toBe('rotated-claude-refresh');
  });

  it('adopts a fresh stored Claude OAuth access token before forced bridge rotation when the failed token differs', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) },
    };
    const now = 2_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'oauth',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'store-already-rotated-access',
        refreshToken: 'store-current-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'claude-acct',
        providerEmail: null,
      },
    });

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-claude-oauth',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const failingAccessTokenFingerprint = computeClaudeSubscriptionAccessTokenFingerprint('old-failed-access');
    const result = await coordinator.refreshClaudeSubscriptionTokensForBridge({
      selection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'oauth' },
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
      forceRefresh: true,
      shouldAdoptCurrentAccessToken: (accessToken) =>
        computeClaudeSubscriptionAccessTokenFingerprint(accessToken) !== failingAccessTokenFingerprint,
    });

    expect(result.accessToken).toBe('store-already-rotated-access');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(api.registerConnectedServiceCredentialPlain).not.toHaveBeenCalled();
  });

  // Invariant guard (CLOSE-18 adopt-fresh-first): pins the BEHAVIOR, not a file path — a forced
  // reactive refresh whose store token differs from the failing token must ADOPT the store token
  // (no rotation, no refresh-token burn) even when that store token sits INSIDE the refresh-expiry
  // window. If a future migration drops adopt-fresh-first or re-over-gates it on the expiry window,
  // this test fails.
  it('INVARIANT: adopts a near-expiry (within refresh window) fresh Claude OAuth token before forced bridge rotation when the failed token differs', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) },
    };
    const now = 2_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'oauth',
      kind: 'oauth',
      // Inside the 60s refresh window (near expiry) but NOT past expiry: the store already rotated
      // to this token, so a concurrent 401 retry must adopt it instead of burning the refresh token.
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'store-already-rotated-access',
        refreshToken: 'store-current-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'claude-acct',
        providerEmail: null,
      },
    });

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-claude-oauth',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const failingAccessTokenFingerprint = computeClaudeSubscriptionAccessTokenFingerprint('old-failed-access');
    const result = await coordinator.refreshClaudeSubscriptionTokensForBridge({
      selection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'oauth' },
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
      forceRefresh: true,
      shouldAdoptCurrentAccessToken: (accessToken) =>
        computeClaudeSubscriptionAccessTokenFingerprint(accessToken) !== failingAccessTokenFingerprint,
    });

    expect(result.accessToken).toBe('store-already-rotated-access');
    // Adopted, not rotated: no provider call, no lease, no re-persist — the refresh token is preserved.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(api.registerConnectedServiceCredentialPlain).not.toHaveBeenCalled();
  });

  it('F6: returns the current Claude OAuth access token WITHOUT a rotation when not forced and the token is still valid', async () => {
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) },
    };
    const now = 2_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'oauth',
      kind: 'oauth',
      // Far from expiry so a non-forced refresh returns the current token without rotating.
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'current-valid-claude-access',
        refreshToken: 'current-claude-refresh',
        idToken: 'fixture-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'claude-acct',
        providerEmail: null,
      },
    });

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain'),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: record } })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const coordinator = createRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-claude-oauth',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const result = await coordinator.refreshClaudeSubscriptionTokensForBridge({
      selection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'oauth' },
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
      forceRefresh: false,
    });

    expect(result.accessToken).toBe('current-valid-claude-access');
    expect(result.anthropicAccountId).toBe('claude-acct');
    expect(result.expiresAt).toBe(now + 3_600_000);
    // No provider call, no lease, no rotation when the current token is still valid.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(api.registerConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    // No refresh token in the bridge response.
    expect(result).not.toHaveProperty('refreshToken');
    expect(JSON.stringify(result)).not.toContain('current-claude-refresh');
  });
});

describe('ConnectedServiceRefreshCoordinator refused credentials reported by running Sessions', () => {
  const serviceId = 'claude-subscription' as const;
  const qualifiedServiceId = 'happier.agent.claude/claude-subscription' as const;
  const memberA = { serviceId, profileId: 'member-a' };

  async function createRefusedSessions(options: Readonly<{ vendorSignedOut?: boolean; renewedForSeconds?: number;
    expiresInSeconds?: number; handOut?: (sessionId: string) => Promise<void>;
    sessionIds?: readonly string[]; apply?: (sessionId: string) => Promise<void> }> = {}) {
    const now = 1_000_000;
    const credentials: Credentials = { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } };
    let revisionNumber = 1;
    const revision = () => `csr_${String(revisionNumber).padStart(22, '0')}` as ConnectedServiceCredentialRevisionV1;
    let record = buildConnectedServiceCredentialRecord({
      now, ...memberA, kind: 'oauth', expiresAt: now + (options.expiresInSeconds ?? 8 * 3_600) * 1_000,
      oauth: { accessToken: 'access-1', refreshToken: 'refresh-1', idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code', tokenType: 'Bearer',
        providerAccountId: 'acct', providerEmail: null },
    });
    const updateHealth = vi.fn(async () => {});
    const checkedAccounts: string[] = [];
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async (input: { profileId: string }) => {
        checkedAccounts.push(input.profileId);
        return { content: { t: 'plain' as const, v: { ...record, profileId: input.profileId } },
          revisionSemantics: 'revisioned' as const, credentialRevision: revision() };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000, credentialRevision: revision() })),
      registerConnectedServiceCredentialPlain: vi.fn(async (input: { content: { v: typeof record } }) => {
        record = input.content.v;
        revisionNumber += 1;
        return { success: true as const, credentialRevision: revision() };
      }),
      updateConnectedServiceCredentialHealth: updateHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    // The vendor: every accepted renewal issues the next token and ends the one before it.
    const renewals = vi.fn();
    installGlobalFetchMock(vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== 'POST') return { ok: true, json: async () => ({}) };
      renewals();
      if (options.vendorSignedOut) return { ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) };
      const next = renewals.mock.calls.length + 1;
      return { ok: true, json: async () => ({ access_token: `access-${next}`, refresh_token: `refresh-${next}`,
        scope: 'user:inference user:profile user:sessions:claude_code', expires_in: options.renewedForSeconds ?? 8 * 3_600 }) };
    }));

    const registry = new ConnectedServiceRuntimeRegistry();
    // A running Session takes the credential over only when it acknowledges the update.
    let acknowledges = false;
    const updatedSessions: string[] = [];
    const heldRevision = (sessionId: string) => readConnectedServiceRuntimeAuthFailureSourceBinding(
      registry.getBySessionId(sessionId)!, qualifiedServiceId)?.credentialRevision ?? null;
    const params = {
      api, credentials, machineIdProvider: () => 'machine-1',
      activeServerDir: await mkdtemp(join(tmpdir(), 'happier-refused-server-')),
      baseDir: await mkdtemp(join(tmpdir(), 'happier-refused-base-')),
      refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: () => now, runtimeRegistry: registry,
      onAuthUpdated: async (event: Pick<Parameters<typeof applyConnectedServiceRefreshToSessions>[0], 'affectedTargets'>) => {
        if (options.apply) {
          return await applyConnectedServiceRefreshToSessions({ affectedTargets: event.affectedTargets, registry,
            trackedSessions: new Map(), apply: async (sessionId) => {
              await options.apply!(sessionId);
              registry.adoptExactCredentialRevisionForTarget({ target: registry.getBySessionId(sessionId)!, serviceId: qualifiedServiceId,
                expectedCredentialRevision: heldRevision(sessionId) as ConnectedServiceCredentialRevisionV1, credentialRevision: revision() });
            } });
        }
        for (const { sessionId } of event.affectedTargets) {
          if (!sessionId) continue;
          updatedSessions.push(sessionId);
          await options.handOut?.(sessionId);
          if (!acknowledges) continue;
          const target = registry.getBySessionId(sessionId)!;
          registry.adoptExactCredentialRevisionForTarget({ target, serviceId: qualifiedServiceId,
            expectedCredentialRevision: heldRevision(sessionId) as ConnectedServiceCredentialRevisionV1, credentialRevision: revision() });
        }
        return undefined;
      },
    };
    let pool = { active: 'member-a', generation: 4 };
    const readGroup = async (): Promise<QualifiedConnectedAccountGroupV4> => ({
      v: 1, ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, groupId: 'pool' },
      incarnation: 'pool-row', displayName: 'Pool', policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, autoSwitch: true },
      activeConnectedAccountId: pool.active, generation: pool.generation, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
      members: ['member-a', 'member-b'].map((connectedAccountId, priority) => ({
        v: 1 as const, connectedAccountId, priority, enabled: true, state: {}, createdAt: 1, updatedAt: 1 })),
    });
    const coordinator = createRefreshCoordinator({ ...params,
      qualifiedConnectedAccountRuntime: { ...createQualifiedServerBoundary(params), readGroup } });

    const sessions = (options.sessionIds ?? ['session-1', 'session-2']).map((happySessionId, index) => ({
      trackingKey: legacyPidSessionTrackingKey(700 + index), startedBy: 'daemon' as const, pid: 700 + index,
      happySessionId, spawnOptions: { directory: '/project' } }));
    for (const session of sessions) {
      registry.registerTarget({ pid: session.pid, sessionId: session.happySessionId, agentId: 'claude',
        materializationKey: session.happySessionId,
        connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: { [qualifiedServiceId]: { source: 'connected', selection: 'group', groupId: 'pool' } } },
        connectedServiceSelectionsEnv: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'group',
          serviceId: qualifiedServiceId, groupId: 'pool', activeProfileId: 'member-a', fallbackProfileId: 'member-a',
          generation: 4, credentialRevision: revision() }]) } });
    }

    // Home owns the pool row; the switch owner above it stays real.
    const commitSwitch = vi.fn(async () => { throw new Error('unexpected pool switch'); });
    const recordObservedFailureState = vi.fn(async () => {});
    const switchCoordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => now,
      loadState: async () => ({ serviceId: qualifiedServiceId, groupId: 'pool', activeProfileId: 'member-a', generation: 4, runtimeStateRevision: 0,
        policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, autoSwitch: true, strategy: 'priority' },
        members: ['member-a', 'member-b'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
        memberStatesByProfileId: new Map() }),
      commitSwitch, recordObservedFailureState, applyGeneration: async () => ({ ok: true, mode: 'hot_apply' }),
    });
    const registeredSource = async ({ sessionId }: Readonly<{ sessionId: string }>) =>
      readConnectedServiceRuntimeAuthFailureSourceBinding(registry.getBySessionId(sessionId)!, qualifiedServiceId);
    const app = createDaemonControlApp({ getChildren: () => sessions, machineId: 'machine', controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {},
      handleConnectedServiceRuntimeAuthFailure: input => handleConnectedServiceRuntimeAuthFailureForSession({ ...input,
        getChildren: () => sessions, switchCoordinator: options.vendorSignedOut ? null : switchCoordinator,
        resolveRegisteredRuntimeAuthFailureSource: registeredSource, resolveCurrentRuntimeAuthFailureSource: registeredSource,
        refreshConnectedServiceCredentialForRuntimeAuthFailure: refresh =>
          coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({ ...refresh, serviceId }) }) });
    const reportRefusal = async (sessionId: string, known: Readonly<{
      expectedCredentialRevision?: string; failingAccessTokenFingerprint?: string;
    }>) => {
      const response = await app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
        headers: { 'x-happier-daemon-token': 'token' }, payload: { sessionId, classification: { kind: 'auth_expired',
          serviceId: qualifiedServiceId, groupId: 'pool', profileId: 'member-a', groupGeneration: 4, resetsAtMs: null,
          planType: null, rateLimits: null, source: 'structured_provider_error', ...known } } });
      return response.json();
    };
    return { coordinator, registry, checkedAccounts, app, renewals, updatedSessions, commitSwitch, recordObservedFailureState, updateHealth, heldRevision,
      reportRefusal, revision, movePool: (active: string) => { pool = { active, generation: pool.generation + 1 }; }, acknowledge: () => { acknowledges = true; }, renew: () =>
        coordinator.refreshConnectedServiceCredentialForSpawnPreflight({ ...memberA, force: true }) };
  }

  it.each([
    { evidence: 'credential revision', known: (old: string) => ({ expectedCredentialRevision: old }) },
    { evidence: 'token fingerprint', known: (old: string) => ({ expectedCredentialRevision: old,
      failingAccessTokenFingerprint: computeConnectedServiceAccessTokenFingerprint('access-1') }) },
    { evidence: 'nothing but the Session binding', known: () => ({}) },
  ])('hands the current credential to Sessions refused with its predecessor ($evidence)', async ({ known }) => {
    const h = await createRefusedSessions();
    try {
      const old = h.revision();
      expect((await h.renew()).status).toBe('refreshed');
      expect(h.renewals).toHaveBeenCalledTimes(1);
      h.updatedSessions.length = 0;
      h.updateHealth.mockClear();
      h.acknowledge();

      const reports = await Promise.all(['session-1', 'session-2'].map(id => h.reportRefusal(id, known(old))));

      expect(h.renewals).toHaveBeenCalledTimes(1);
      expect(reports).toEqual([0, 1].map(() => expect.objectContaining({ ok: true, result: expect.objectContaining({ status: 'credential_refreshed' }) })));
      expect([...h.updatedSessions].sort()).toEqual(['session-1', 'session-2']);
      expect(['session-1', 'session-2'].map(h.heldRevision)).toEqual([h.revision(), h.revision()]);
      expect(h.commitSwitch).not.toHaveBeenCalled();
      expect(h.recordObservedFailureState).not.toHaveBeenCalled();
      expect(h.updateHealth).not.toHaveBeenCalledWith(expect.objectContaining({ health: expect.objectContaining({ status: expect.not.stringMatching('connected') }) }));
    } finally { await h.app.close(); }
  });

  it.each([
    { trouble: 'has lost its Agent process', restarted: ['session-7'], firstReport: 'credential_refreshed',
      hotApply: async () => ({ ok: false as const, errorCode: 'hot_apply_restart_required' }) },
    { trouble: 'is not reachable yet', restarted: [], firstReport: 'recovery_handler_failed',
      hotApply: async () => { throw createRpcCallError({ error: 'RPC method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }); } },
    { trouble: 'gets a newer sign-in meanwhile', restarted: [], firstReport: 'recovery_handler_failed',
      hotApply: async () => ({ ok: false as const, errorCode: 'credential_revision_superseded' }) },
  ] satisfies ReadonlyArray<Readonly<{ trouble: string; restarted: string[]; firstReport: string;
    hotApply: SwitchSessionConnectedServiceAuthInput['hotApply'] }>>)('goes on with six Sessions of a pool when the seventh $trouble', async ({ hotApply, restarted, firstReport }) => {
    const pool = Array.from({ length: 7 }, (_, index) => `session-${index + 1}`);
    const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
    const accountBindings = { v: 2 as const, bindingsByServiceId: {
      [qualifiedServiceId]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'member-a' } } };
    const restarts: string[] = [];
    let seventhTakesIt = false;
    const h = await createRefusedSessions({ sessionIds: pool, apply: async (sessionId) => {
      const result = await applyConnectedServiceAuthGenerationToTrackedSession({
        postSwitchVerificationMode: { kind: 'disabled_for_test_only', reason: 'the hand-out is under test' },
        getChildren: () => [{ trackingKey: legacyPidSessionTrackingKey(1), startedBy: 'daemon', pid: 1, happySessionId: sessionId,
          spawnOptions: { directory: '/project', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }, connectedServices: accountBindings } }],
        api: { listConnectedServiceProfiles: async () => ({ serviceId: qualifiedServiceId, profiles: [] }) },
        qualifiedConnectedAccountApi: { readGroup: async () => null,
          listAccounts: async () => QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
            ref: { service, accountId: 'member-a' }, status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null, scopes: [] }] }) },
        resolveContinuity: async () => ({ mode: 'hot_apply' }),
        restartSession: async (tracked) => { restarts.push(String(tracked.happySessionId)); },
        hotApply: sessionId === 'session-7' && !seventhTakesIt ? hotApply : async () => ({ ok: true }),
        registerHotApplyTargets: () => {}, emitSessionEvent: () => {}, reason: 'automatic_runtime_failure',
        request: { sessionId, agentId: 'claude', bindings: accountBindings, rematerializeServiceId: qualifiedServiceId },
      });
      if (!result.ok) throw createConnectedServiceAuthGenerationApplyFailureError(result);
    } });
    const known = { expectedCredentialRevision: h.revision() };
    const report = async (id: string) => (await h.reportRefusal(id, known)).result.status;
    try {
      // The seventh comes first, so that its trouble meets the shared hand-out before the others.
      const [seventh, ...six] = await Promise.all([...pool].reverse().map(report));

      expect(six).toEqual(Array.from({ length: 6 }, () => 'credential_refreshed'));
      expect(seventh).toBe(firstReport);
      expect(restarts).toEqual(restarted);
      expect(pool.slice(0, 6).map(h.heldRevision)).toEqual(Array.from({ length: 6 }, () => h.revision()));

      if (restarted.length === 0) {
        seventhTakesIt = true;
        expect(await report('session-7')).toBe('credential_refreshed');
      }
      expect(h.heldRevision('session-7')).toBe(h.revision());
      expect(h.renewals).toHaveBeenCalledTimes(1);
      expect(h.commitSwitch).not.toHaveBeenCalled();
    } finally { await h.app.close(); }
  });

  it('renews once when Sessions without token evidence are refused one after another', async () => {
    const h = await createRefusedSessions();
    try {
      expect((await h.reportRefusal('session-1', {})).result.status).toBe('credential_refreshed');
      h.acknowledge();
      expect((await h.reportRefusal('session-2', {})).result.status).toBe('credential_refreshed');
      expect(h.renewals).toHaveBeenCalledTimes(1);
      expect(h.commitSwitch).not.toHaveBeenCalled();
    } finally { await h.app.close(); }
  });

  it('renews the current credential exactly once when both Sessions were refused with it', async () => {
    const h = await createRefusedSessions();
    try {
      h.acknowledge();
      const known = { expectedCredentialRevision: h.revision(),
        failingAccessTokenFingerprint: computeConnectedServiceAccessTokenFingerprint('access-1') };
      const reports = await Promise.all(['session-1', 'session-2'].map(id => h.reportRefusal(id, known)));
      expect(reports.map(report => report.result.status)).toEqual(['credential_refreshed', 'credential_refreshed']);
      expect(h.renewals).toHaveBeenCalledTimes(1);
      expect(h.heldRevision('session-1')).toBe(h.revision());
    } finally { await h.app.close(); }
  });

  it('renews for a Session refused with the current credential while another takes it over', async () => {
    const h = await createRefusedSessions();
    try {
      const old = h.revision();
      await h.renew();
      h.acknowledge();
      const reports = await Promise.all([
        h.reportRefusal('session-1', { expectedCredentialRevision: old }),
        h.coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({ ...memberA, sessionId: 'session-2',
          refusedCredential: { credentialRevision: h.revision() } }),
      ]);
      expect(reports[0].result.status).toBe('credential_refreshed');
      expect(reports[1].status).toBe('refreshed');
      expect(h.renewals).toHaveBeenCalledTimes(2);
    } finally { await h.app.close(); }
  });

  it('renews a credential refused by a Session while that same credential is still being distributed', async () => {
    let finishDistribution!: () => void;
    const distributing = new Promise<void>(resolve => { finishDistribution = resolve; });
    const h = await createRefusedSessions({
      handOut: async sessionId => { if (sessionId === 'session-2') await distributing; },
    });
    h.acknowledge();
    const previousRenewal = h.renew();
    try {
      await vi.waitFor(() => expect(h.updatedSessions).toContain('session-2'));
      const refusedRevision = h.heldRevision('session-1');
      expect(refusedRevision).toBe(h.revision());
      const recovery = h.coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
        ...memberA, sessionId: 'session-1', refusedCredential: {
          credentialRevision: refusedRevision!,
          accessTokenFingerprint: computeConnectedServiceAccessTokenFingerprint('access-2'),
        },
      });
      // The service owner can receive the first Session's refusal while the other Session takes the credential over.
      await new Promise<void>(resolve => setImmediate(resolve));
      finishDistribution();

      expect((await previousRenewal).credential?.oauth?.accessToken).toBe('access-2');
      expect((await recovery).credential?.oauth?.accessToken).toBe('access-3');
      expect(h.heldRevision('session-1')).toBe(h.revision());
      expect(h.renewals).toHaveBeenCalledTimes(2);
    } finally { finishDistribution(); await previousRenewal; await h.app.close(); }
  });

  it('still renews an ending credential for a Session start while another Session takes it over', async () => {
    const h = await createRefusedSessions({ renewedForSeconds: 30 });
    try {
      const old = h.revision();
      await h.renew();
      h.acknowledge();
      const [, start] = await Promise.all([
        h.coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({ ...memberA, sessionId: 'session-1',
          refusedCredential: { credentialRevision: old } }),
        h.coordinator.refreshConnectedServiceCredentialForSpawnPreflight(memberA),
      ]);
      expect(h.renewals).toHaveBeenCalledTimes(2);
      expect(start.credential?.oauth?.accessToken).toBe('access-3');
    } finally { await h.app.close(); }
  });

  it('hands a renewed credential to every Session when the pool moves during the hand-out', async () => {
    const h = await createRefusedSessions();
    try {
      const handedOut: unknown[] = [];
      materializeConnectedServicesForSpawnOverride.mockImplementation(() => async (params: Parameters<typeof materializeConnectedServicesForSpawn>[0]) => {
        const selection = params.selectionsByServiceId?.get(qualifiedServiceId) ?? params.selectionsByServiceId?.get(serviceId);
        handedOut.push(selection?.kind === 'group' ? [selection.activeProfileId, selection.generation] : null);
        if (handedOut.length === 1) h.movePool('member-b');
        return { env: {}, targetMaterializedRoot: null, cleanupOnFailure: null, cleanupOnExit: null };
      });
      expect((await h.renew()).status).toBe('refreshed');
      expect(handedOut).toEqual([['member-a', 4], ['member-b', 5]]);
      expect(h.updatedSessions).toEqual(['session-1', 'session-2']);
    } finally { await h.app.close(); }
  });

  it.each([
    { handedOut: 'a renewed credential', expiresInSeconds: 30, renewals: 1 },
    { handedOut: 'the credential of a stale home', expiresInSeconds: 8 * 3_600, renewals: 0 },
  ])('checks another account while $handedOut waits for a busy Session', async ({ expiresInSeconds, renewals }) => {
    let endTurn!: () => void;
    const busy = new Promise<void>((resolve) => { endTurn = resolve; });
    const h = await createRefusedSessions({ expiresInSeconds, handOut: async (sessionId) => { if (sessionId === 'session-1') await busy; } });
    if (renewals === 0) {
      getConnectedServiceMaterializedHomeFreshnessOverride.mockImplementation(() => ({ isMaterializedHomeStale: async () => true }));
    }
    const loop = startConnectedServiceRefreshLoop({ enabled: true, tickMs: 60_000, coordinator: h.coordinator,
      runImmediately: true, onTickError: () => {} });
    try {
      await vi.waitFor(() => expect(h.updatedSessions).toContain('session-1'));
      h.registry.registerTarget({ pid: 710, sessionId: 'session-3', agentId: 'claude', materializationKey: 'session-3',
        connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: { [serviceId]: { source: 'connected', profileId: 'member-c' } } } });
      loop?.wake();
      await vi.waitFor(() => expect(h.checkedAccounts).toContain('member-c'), { timeout: 3_000 });
      expect(h.updatedSessions).not.toContain('session-2');
      expect(h.renewals).toHaveBeenCalledTimes(renewals);
      endTurn();
      await vi.waitFor(() => expect(h.updatedSessions).toContain('session-2'));
      expect(h.renewals).toHaveBeenCalledTimes(renewals);
    } finally { endTurn(); await loop?.stop(); await h.app.close(); }
  });

  it('still asks to sign in again when the vendor ended the account', async () => {
    const h = await createRefusedSessions({ vendorSignedOut: true });
    try {
      const report = await h.reportRefusal('session-1', { expectedCredentialRevision: h.revision() });
      expect(h.renewals).toHaveBeenCalledTimes(1);
      expect(report.result).toMatchObject({ status: 'recovery_action_required', action: { kind: 'reconnect_profile' } });
      expect(h.updateHealth).toHaveBeenCalledWith(expect.objectContaining({ health: expect.objectContaining({ status: 'needs_reauth', reconnectRequired: true }) }));
    } finally { await h.app.close(); }
  });
});
