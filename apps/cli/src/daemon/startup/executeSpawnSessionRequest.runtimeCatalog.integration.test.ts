import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { takeSessionLaunchSecretValues } from '@/agent/runtime/session/process/agentRuntimeRunnerEnvironment';
import axios, { AxiosHeaders, type AxiosResponse } from 'axios';
import { z } from 'zod/mini';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ManagedSessionTarget, ManagedSessionTargetRequest } from '@/machines/managed/acquire';

import {
  ScmBackendContributionSchema,
  CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES,
  ConnectedServiceBindingsV2IngressSchema,
  DEFAULT_PROVIDER_SETTINGS_V1,
  ProviderConnectionIdSchema,
  ProviderRuntimeBindingBasisV1Schema,
  createProviderBindingSecurityFingerprintV1,
  createProviderErrorV1,
  deriveSessionCreationTagV1,
  ScmHostingProviderContributionSchema,
  isConnectedServiceUxDiagnosticSpawnErrorDetail,
  type QualifiedConnectedAccountPurposeBindingsV1,
  type ProviderRuntimeBindingBasisV1,
} from '@happier-dev/protocol';
import {
  GITHUB_SCM_HOSTING_PROVIDER_ID,
  PLUGIN_MANIFEST as GITHUB_PLUGIN_MANIFEST,
} from '@happier-dev/plugins-scm-github';
import { manifest as GIT_PLUGIN_MANIFEST } from '@happier-dev/plugins-scm-git';
import type { VendorResumeSupportParams } from '@/agent/catalog/types';
import { SPAWN_SESSION_ERROR_CODES } from '@/rpc/handlers/registerSessionHandlers';
import { SPAWN_SESSION_ERROR_DETAIL_KINDS, isConnectedServiceResumeUnreachableSpawnErrorDetail } from '@happier-dev/protocol';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '../connectedServices/connectedServiceChildEnvironment';
import { consumeProviderBindingLaunchHandoffFromEnvironments } from '@/plugins/runtime/providerBindings/handoff';
import type { ProviderSpawnAuthorizationAttempt } from '@/providers/spawn/authorize';
import type { TrackedSession } from '../types';
import {
  createConnectedAccountPurposeBindingOwner,
  type ConnectedAccountPurposeBindingOwnerDependencies,
} from '../connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AIBackendProfileSchema } from '@happier-dev/protocol';
import { AcpCatalogRecordV1Schema, type AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { parseStoredProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createCustomAcpAdmissionRuntimeFixture } from './customAcpAdmission.testkit';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { PluginAccountSettingsRecordAdapter, PluginAccountSettingsRecordRead } from '@/plugins/runtime/invocation/services/settings';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { writeKimiFixture } from '@/plugins/runtime/exec/system/tools/kimiReadiness.testkit';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { withTempDir } from '@/testkit/fs/tempDir';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { NO_TEAM_CAPABILITIES_V1 } from '@happier-dev/protocol/teams';
import { TeamsPageV1Schema, resolveTeamAdmissionProjectionV1 } from '@happier-dev/protocol/teams/projections';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY =
  'HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_V1_JSON';

const hoisted = vi.hoisted(() => {
  const vendorResumeSupport = vi.fn((_: VendorResumeSupportParams) => false);
  const resolveSpawnBackendIdentity = vi.fn();
  const getVendorResumeSupport = vi.fn(async () => vendorResumeSupport);
  const requireCatalogEntry = vi.fn();
  const refreshAccountSettingsForMinimumVersion = vi.fn();
  const acquireAuthoritativePluginRuntimeRegistryLease = vi.fn();
  const resolveMergedContributionRegistry = vi.fn();
  const createRuntimeProviderSpawnAuthorizationAttempt = vi.fn();
  const fetchForkChildSessionOrThrow = vi.fn();
  const updateSessionMetadataWithRetry = vi.fn();
  const ensureSessionDirectory = vi.fn<typeof import('./ensureSessionDirectory')['ensureSessionDirectory']>(async () => ({
    ok: false,
    response: {
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.DIRECTORY_CREATE_FAILED,
      errorMessage: 'Directory setup failed.',
    },
  }));

  return {
    activeServerDir: null as string | null,
    refusedManagedOwnerRecordPath: null as string | null,
    vendorResumeSupport,
    resolveSpawnBackendIdentity,
    getVendorResumeSupport,
    requireCatalogEntry,
    refreshAccountSettingsForMinimumVersion,
    acquireAuthoritativePluginRuntimeRegistryLease,
    resolveMergedContributionRegistry,
    createRuntimeProviderSpawnAuthorizationAttempt,
    fetchForkChildSessionOrThrow,
    updateSessionMetadataWithRetry,
    ensureSessionDirectory,
  };
});

const ORIGINAL_PLATFORM_DESCRIPTOR = Object.getOwnPropertyDescriptor(process, 'platform');

// OS write boundary: the managed owner still publishes, reads, proves and binds
// real records; this refusal is enabled only after the spawn has been accepted.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (hoisted.refusedManagedOwnerRecordPath
        && String(args[0]).startsWith(`${hoisted.refusedManagedOwnerRecordPath}.`)
        && String(args[0]).endsWith('.tmp')) {
        throw Object.assign(new Error('managed owner binding write unavailable'), { code: 'EACCES' });
      }
      return await actual.open(...args);
    },
  };
});

vi.mock('@/session/runtime/catalogHooks', () => ({
  getVendorResumeSupport: hoisted.getVendorResumeSupport,
}));

vi.mock('@/agent/catalog/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/catalog/registry')>();
  return {
    ...actual,
    // The spawn path reads the catalog through the typed-unavailable lookup;
    // both names resolve to the one controlled entry in these tests.
    findCatalogEntry: hoisted.requireCatalogEntry,
    requireCatalogEntry: hoisted.requireCatalogEntry,
  };
});

vi.mock('@/configuration', async (importOriginal) => ({
  configuration: {
    happyHomeDir: '/tmp/happier-home',
    settingsFile: '/tmp/happier-home/settings.json',
    readHomeClientCertificateForUrl: () => undefined,
    organizationPolicy: { status: 'absent' },
    get activeServerDir() { return hoisted.activeServerDir ?? '/tmp/happier-home/servers/active'; },
    activeServerId: 'dev-local',
    serverUrl: 'http://dev-public.example.test',
    apiServerUrl: 'http://127.0.0.1:53288',
    publicServerUrl: 'http://dev-public.example.test',
    webappUrl: 'http://dev-web.example.test',
    daemonSpawnHookDispatchTimeoutMs: (await importOriginal<typeof import('@/configuration')>()).configuration.daemonSpawnHookDispatchTimeoutMs,
  },
}));

// OS credential-store boundary: the configured runtime must see the same
// keyless Account identity that the daemon admitted, without reading local keys.
vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: vi.fn(async () => createParams().credentials),
}));

vi.mock('@/settings/accountSettings/refreshAccountSettingsForMinimumVersion', () => ({
  refreshAccountSettingsForMinimumVersion: hoisted.refreshAccountSettingsForMinimumVersion,
}));

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: vi.fn(),
    debugLargeJson: vi.fn(),
    info: vi.fn(),
    infoFile: vi.fn(),
    warn: vi.fn(),
    warnLocalFile: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@/session/backendTargets/resolveConcreteBackendTargetRefs', () => ({
  resolveConcreteCompatBackendTargetRefs: vi.fn(),
  resolveConcreteBackendTargetRefV2: vi.fn(),
}));

vi.mock('@/plugins/runtime/reload/runtimeLease', () => ({
  acquireAuthoritativePluginRuntimeRegistryLease: hoisted.acquireAuthoritativePluginRuntimeRegistryLease,
}));

vi.mock('@/plugins/projection/registry/createResolvedContributionRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/plugins/projection/registry/createResolvedContributionRegistry')>();
  return {
    ...actual,
    resolveMergedContributionRegistry: hoisted.resolveMergedContributionRegistry,
  };
});

vi.mock('../spawn/resolveSpawnBackendIdentity', () => ({
  resolveSpawnBackendIdentity: hoisted.resolveSpawnBackendIdentity,
}));

vi.mock('../spawn/resolveSpawnChildEnvironment', async (importOriginal) => ({
  ...await importOriginal<typeof import('../spawn/resolveSpawnChildEnvironment')>(),
  resolveSpawnChildEnvironment: vi.fn(),
}));

vi.mock('@/providers/spawn/authorize', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/providers/spawn/authorize')>();
  return {
    ...actual,
    createRuntimeProviderSpawnAuthorizationAttempt: hoisted.createRuntimeProviderSpawnAuthorizationAttempt,
  };
});

vi.mock('../spawn/createSpawnLifecycleCallbacks', () => ({
  createSpawnLifecycleCallbacks: vi.fn(),
}));

vi.mock('../spawn/routeSpawnModeAndWaitForWebhook', async (importOriginal) => ({
  ...await importOriginal<typeof import('../spawn/routeSpawnModeAndWaitForWebhook')>(),
  routeSpawnModeAndWaitForWebhook: vi.fn(),
}));

vi.mock('../spawn/resolveSpawnBackendIdentity', () => ({
  resolveSpawnBackendIdentity: hoisted.resolveSpawnBackendIdentity,
}));

vi.mock('../connectedServices/resolveConnectedServiceAuthForSpawn', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../connectedServices/resolveConnectedServiceAuthForSpawn')>();
  return {
    ...actual,
    resolveConnectedServiceAuthForSpawn: vi.fn(),
  };
});

vi.mock('../connectedServices/shouldResolveConnectedServiceAuthForSpawn', () => ({
  shouldResolveConnectedServiceAuthForSpawn: vi.fn(() => false),
}));

vi.mock('./ensureSessionDirectory', () => ({
  ensureSessionDirectory: hoisted.ensureSessionDirectory,
}));

vi.mock('../sessionAttachFile', () => ({
  createSessionAttachFile: vi.fn(),
}));

vi.mock('../processSupervision/sessionRunnerRespawnDescriptor', () => ({
  SessionRunnerRespawnDescriptorV1Schema: z.any(),
  buildTrackedSessionRespawnEnvironmentVariables: vi.fn(),
}));

vi.mock('@/session/actions/lifecycle/fork/forkChildSessionRecovery', () => ({
  fetchForkChildSessionOrThrow: hoisted.fetchForkChildSessionOrThrow,
  cleanupForkChildBestEffort: vi.fn(async () => undefined),
  archiveSessionBestEffort: vi.fn(async () => undefined),
}));

vi.mock('@/session/metadata/updateSessionMetadataWithRetry', () => ({
  updateSessionMetadataWithRetry: hoisted.updateSessionMetadataWithRetry,
}));

// HTTP boundary of a daemon-committed launch Session: the row read and the
// Account currentness read behind the attach context, and the archive write.
const committedSessionNetwork = vi.hoisted(() => ({
  fetchSessionByIdCompat: vi.fn(),
  fetchAccountEncryptionCurrentness: vi.fn(),
  setSessionArchivedStateById: vi.fn(),
}));
vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>()),
  fetchSessionByIdCompat: committedSessionNetwork.fetchSessionByIdCompat,
}));
vi.mock('@/api/client/connectedServiceCredentialApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client/connectedServiceCredentialApi')>()),
  fetchAccountEncryptionCurrentness: committedSessionNetwork.fetchAccountEncryptionCurrentness,
}));
vi.mock('@/session/services/sessionArchivedStateById', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/session/services/sessionArchivedStateById')>()),
  setSessionArchivedStateById: committedSessionNetwork.setSessionArchivedStateById,
}));

/** What Session start admission hands the spawn for a fresh Preset start without required secrets. */
const ADMITTED_PRESET = { admittedPresetSecretBindingsV1: { requirements: [], bindings: {} } };

function createParams() {
  return {
    options: {
      directory: '/tmp/project',
      sessionId: 'session-1',
      resume: 'vendor-session-1',
      // These generic fixtures select native auth; default-purpose admission
      // has dedicated Account/Team inputs in the cases below.
      connectedServices: { v: 2 as const, bindingsByServiceId: {} },
      runtimeDescriptorV1: {
        v: 1 as const,
        agentId: 'codex',
        agent: { backendMode: 'acp' },
      },
    },
    credentials: {
      token: 'token-1',
      encryption: null,
    },
    api: { getOrCreateSession: sessionBirth } as never,
    connectedServicesMaterializationBaseDir: '/tmp/connected-services',
    connectedServiceRefreshCoordinator: null,
    connectedServiceQuotasCoordinator: null,
    connectedServiceRuntimeRegistry: { registerTarget: vi.fn() },
    trackedSessionsByKey: new Map(),
    spawnAwaiterByKey: new Map(),
    spawnResultResolverByKey: new Map(),
    spawnWebhookTimeoutByKey: new Map(),
    resolveCanonicalTrackedSessionId: vi.fn(() => 'tracked-session-1'),
    onChildExited: vi.fn(),
    spawnResourceCleanupByKey: new Map(),
    sessionAttachCleanupByKey: new Map(),
    processEnv: {},
  } as const;
}

let sessionBirth: Awaited<ReturnType<typeof serveSessionBirth>>;
let profileRows: unknown[] = [];
let fixtureAcpCatalog: AcpCatalogSnapshotV1 | undefined;
let admittedAgentFixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;

async function setAccountSnapshot(input: Readonly<{
  settings: Readonly<Record<string, unknown>>;
  settingsVersion?: number;
  acpCatalog?: AcpCatalogSnapshotV1;
  providerConnectionsCatalog?: ActiveAccountSettingsSnapshot['providerConnectionsCatalog'];
  secretBindingsByProfileId?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}>) {
  const { profiles, ...settings } = input.settings;
  // The Account HTTP boundary stores destination rows. Settings is no longer
  // the authoritative producer of launch-profile definitions.
  profileRows = (Array.isArray(profiles) ? profiles : []).map((profile: unknown) => ({
    id: profile && typeof profile === 'object' ? Reflect.get(profile, 'id') : '',
    revision: 1,
    // The Home reads a stored Preset with this reader and serves it in the current body version.
    content: parseStoredProfileRecordContentV1({ t: 'plain', v: { v: 1,
      id: profile && typeof profile === 'object' ? Reflect.get(profile, 'id') : '',
      definition: { kind: 'inline', profile }, enabled: true,
      promptStack: [], skillSeeds: [], secretBindings: input.secretBindingsByProfileId?.[String(Reflect.get(Object(profile), 'id'))] ?? {},
    } }),
  }));
  fixtureAcpCatalog = input.acpCatalog;
  const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
  const { resolveAccountSettingsScopeKey } = await import('@/settings/accountSettings/accountSettingsScopeKey');
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse(settings), rawSettings: settings,
    settingsVersion: input.settingsVersion ?? 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
    scopeKey: resolveAccountSettingsScopeKey(createParams().credentials), acpCatalog: input.acpCatalog,
    providerConnectionsCatalog: input.providerConnectionsCatalog });
}

function homeResponse<T>(data: T): AxiosResponse<T> {
  return { data, status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } };
}

async function serveSpawnFixtureSecret(value = 'synthetic-spawn-material') {
  const { sealSavedSecretResourceStoredContentV1 } = await import('@happier-dev/protocol');
  const { SavedSecretResourceMaterialsResponseV1Schema } = await import('@happier-dev/protocol/account/settings/savedSecretCatalogV1');
  const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
    resourceId: 'spawn-fixture', encryptionMode: 'plain', recipientEnvelope: null,
    entry: { ref: 'happier:shared-secret:v1:spawn-fixture', source: 'shared_resource', relationship: 'owner',
      ownerAccountId: 'owner', name: 'Spawn fixture', kind: 'token', revision: 1, materialStatus: 'ready',
      capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'spawn-fixture', mode: 'plain',
      content: { v: 1, name: 'Spawn fixture', kind: 'token', value } }),
  }] });
  const ordinaryGet = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, config) => new URL(String(url)).pathname === '/v1/account/saved-secrets/resources/materials'
    ? homeResponse(materials) : ordinaryGet(url, config));
}

function configuredAcpCatalog(): AcpCatalogSnapshotV1 {
  return { status: 'ready', revision: 4, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
    id: 'review-bot', name: 'review-bot', title: 'Review Bot',
    launch: { kind: 'command', command: 'review-bot', args: [] }, env: {},
    capabilities: { supportsLoadSession: true }, createdAt: 1, updatedAt: 1,
  }] }) };
}

function createRegistryWithBackendOwners(ownersByBackendId: Record<string, string>) {
  return {
    ...createResolvedContributionRegistry({}),
    agentDefinitionsById: new Map(
      Object.entries(ownersByBackendId).map(([agentId, pluginId]) => {
        const localAgentId = agentId === 'ohMyPi' ? 'ohmypi' : agentId;
        return [agentId, {
          id: agentId,
          identity: { pluginId, localId: localAgentId },
          provenance: 'first_party' as const,
          source: { kind: 'bundled' as const },
          pluginId,
          definition: { id: agentId, kindVersion: 1, ownedBackendIds: [agentId] },
          richDefinition: {
            provenance: 'first_party' as const,
            definition: {
              id: localAgentId,
              title: { key: `agents.${agentId}.title`, fallback: agentId },
              runtime: { kind: 'custom' as const },
              primary: 'sessions' as const,
              capabilities: {
                sessions: {
                  open: ['create' as const],
                  delivery: ['newTurn' as const],
                  cancel: true,
                },
              },
            },
          },
        }];
      }),
    ),
    agentRuntimeDefinitionsById: new Map(
      Object.entries(ownersByBackendId).map(([backendId, pluginId]) => [
        backendId,
        {
          id: backendId,
          agentId: backendId,
          pluginId,
        },
      ]),
    ),
  };
}

function createAdmittedRuntimeRegistry(
  ownersByBackendId: Record<string, string>,
  contributes = createRegistryWithBackendOwners(ownersByBackendId),
) {
  return {
    contributes,
    pluginDiagnosticsByPluginId: {},
    agentRuntimesByAgentId: new Map(
      Object.entries(ownersByBackendId).map(([agentId, pluginId]) => [agentId, {
        pluginId,
        pluginVersion: '1.0.0',
        agentId,
        localAgentId: agentId === 'ohMyPi' ? 'ohmypi' : agentId,
        occurrenceId: `${agentId}-occurrence`,
        sourceCustody: {
          kind: 'managed' as const,
          immutableGenerationId: `${agentId}-immutable-generation`,
          installSource: 'localPath' as const,
        },
        hasPrimaryRuntime: true as const,
        // The admitted native factory: these Agents declare no CLI.
        sessionRunnerFactoryBinding: {
          v: 1 as const, pluginId, pluginVersion: '1.0.0', agentId,
          localAgentId: agentId === 'ohMyPi' ? 'ohmypi' : agentId,
          sourceCustody: { kind: 'managed' as const, immutableGenerationId: `${agentId}-immutable-generation`, installSource: 'localPath' as const },
          locator: { module: './agent.mjs', export: 'createAgentRuntime', runtimeApiVersion: 1 as const },
          normalizedModulePath: 'agent.mjs', loadMode: 'immutable-js' as const,
        },
        retirementSignal: new AbortController().signal,
        isCurrent: () => true,
        createAgentRuntimeSurfaceInvocationContext: vi.fn(async () => ({} as never)),
        // Terminal presentation reads the admitted Agent surface before spawn.
        // This native boundary has no presentation and must never open a Session.
        createRuntime: vi.fn(async () => ({ sessions: {
          open: async () => { throw new Error('Unexpected native Session open in spawn fixture'); },
        } })),
      }]),
    ),
    runtimeCapabilitiesByPluginId: new Map(
      Object.values(ownersByBackendId).map((pluginId) => [
        pluginId,
        new Set(['agents' as const, 'sessionHooks' as const]),
      ]),
    ),
    activateContributionsOnDemand: vi.fn<ResolvedExecutablePluginRuntimeRegistry['activateContributionsOnDemand']>(async () => []),
  };
}

function createManagedProviderRuntimeBindingBasis(input: Readonly<{
  connectionId: ReturnType<typeof ProviderConnectionIdSchema.parse>;
  pluginId: string;
  providerLocalId: string;
}>): ProviderRuntimeBindingBasisV1 {
  return ProviderRuntimeBindingBasisV1Schema.parse({
    v: 1,
    deployment: {
      kind: 'managedLocal',
      implementationIdentity: {
        pluginId: input.pluginId,
        localId: input.providerLocalId,
      },
      managedRuntime: {
        kind: 'managed',
        dependencies: [],
        endpointTemplateIds: ['responses'],
        connectedAccounts: [],
        requestAuthUses: [],
      },
      purposeBindings: { v: 1, bindings: [] },
    },
    agentTargetKey: 'agent:happier.agent.codex/codex',
    connectionId: input.connectionId,
    contributionKey: `${input.pluginId}/${input.providerLocalId}`,
    endpoint: {
      endpointTemplateId: 'responses',
      protocol: 'openai-responses',
      publicHeaders: {},
    },
    runtimeCredentialTransport: null,
    prepared: { v: 1, materialization: 'engineConfig' },
    adapterVersion: 1,
    credentialAuthorization: {
      connectionSecurityFingerprint: 'connection-security',
      grantFingerprint: 'grant',
    },
    agentSupport: {
      acceptsProtocols: ['openai-responses'],
      required: { streaming: true },
      credentialSupport: {
        supportsNoAuth: true,
        apiKeyTransports: [],
      },
      authIsolation: {
        suppressConnectedServiceIds: [],
        ownedEnvKeys: [],
      },
      materialization: 'engineConfig',
      applyPolicy: 'restart_session',
      supportsFreeformModelIds: true,
    },
  });
}

function createSpawnPurposeBindingOwner() {
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected Account transport in spawn fixture'); };
  return createConnectedAccountPurposeBindingOwner({
    store: { read: async () => ({ v: 1, bindings: [] }), update: unexpected, subscribe: () => ({ dispose() {} }) },
    selectTarget: unexpected,
    resolveTarget: unexpected,
    materializeAccount: unexpected,
    projectTargetAccounts: unexpected,
    assertTargetAccountMaterializable: unexpected,
  });
}

/** The Home commits a fresh Session before its launch; the launch then reads the committed row back. */
async function serveSessionBirth(sessionId: string, attachFilePath: string) {
  const getOrCreateSession = vi.fn(async (input: { metadata: Record<string, unknown> }) => ({
    id: sessionId, metadata: input.metadata,
    sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
    launchWitness: {
      accountEncryptionMode: 'plain' as const,
      rawSession: {
        id: sessionId, seq: 0, encryptionMode: 'plain', metadataVersion: 1,
        metadata: JSON.stringify(input.metadata), agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
      },
    },
  }));
  committedSessionNetwork.fetchSessionByIdCompat.mockImplementation(async () => ({
    id: sessionId, seq: 0, encryptionMode: 'plain', metadataVersion: 1,
    metadata: JSON.stringify(getOrCreateSession.mock.calls[0]?.[0].metadata ?? {}),
    agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
  }));
  committedSessionNetwork.fetchAccountEncryptionCurrentness.mockResolvedValue(createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
  const { createSessionAttachFile } = await import('../sessionAttachFile');
  vi.mocked(createSessionAttachFile).mockResolvedValue({ filePath: attachFilePath, cleanup: async () => {} });
  return getOrCreateSession;
}

/** A fresh own start of an admitted built-in Agent, with the real child environment decision. */
async function prepareAdmittedAgentStart(agentId: string, sessionId: string, accountSettingsRecordAdapter?: PluginAccountSettingsRecordAdapter) {
  const projection = await vi.importActual<typeof import('@/plugins/projection/registry/createResolvedContributionRegistry')>('@/plugins/projection/registry/createResolvedContributionRegistry');
  hoisted.resolveMergedContributionRegistry.mockImplementation(projection.resolveMergedContributionRegistry);
  admittedAgentFixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
    pluginIds: [`happier.agent.${agentId}`], accountStorageDependencies: { readCredentials: async () => null },
    ...(accountSettingsRecordAdapter ? { accountSettingsRecordAdapter } : {}),
  } });
  const { registry, happyHomeDir } = admittedAgentFixture;
  hoisted.resolveMergedContributionRegistry.mockResolvedValue(registry.contributes);
  hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValue({
    registry, source: 'active', release: async () => {},
  });
  hoisted.requireCatalogEntry.mockReturnValue(registry.contributes.catalogEntriesById[agentId]);
  const backendTarget = { kind: 'backend', sourceKind: 'built_in', backendId: agentId } as const;
  hoisted.resolveSpawnBackendIdentity.mockResolvedValue({ ok: true, normalizedExistingSessionId: '',
    effectiveResume: '', effectiveBackendTargetV2: backendTarget, sessionAttachPayload: null, catalogAgentId: agentId });
  hoisted.ensureSessionDirectory.mockResolvedValue({ ok: true, directoryCreated: false });
  const getOrCreateSession = await serveSessionBirth(sessionId, join(happyHomeDir, 'attach.json'));
  const childEnvironment = await import('../spawn/resolveSpawnChildEnvironment');
  const actualChild = await vi.importActual<typeof childEnvironment>('../spawn/resolveSpawnChildEnvironment');
  vi.mocked(childEnvironment.resolveSpawnChildEnvironment).mockImplementation(actualChild.resolveSpawnChildEnvironment);
  const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
  vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValue({ type: 'success', sessionId });
  const input = {
    ...createParams(), api: { getOrCreateSession } as never,
    organizationPolicy: { status: 'absent' },
    activateSessionPurposeBindings: createSpawnPurposeBindingOwner().activateSessionPurposeBindings,
    processEnv: { PATH: '', HOME: happyHomeDir, USERPROFILE: happyHomeDir },
    options: { directory: happyHomeDir, backendTarget,
      agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agentId}`, localId: agentId } },
      connectedServices: { v: 2, bindingsByServiceId: {} } },
  } as const;
  return { input, getOrCreateSession, routeSpawnModeAndWaitForWebhook };
}

async function configureProviderBoundExistingSessionSpawn(input: Readonly<{
  providerCleanupFailure?: Error;
  materialization?: 'engineConfig' | 'spawnEnv';
  suppressConnectedServiceIds?: readonly string[];
}> = {}) {
  const materialization = input.materialization ?? 'engineConfig';
  const connectionId = ProviderConnectionIdSchema.parse('pc_gateway');
  const runtimeBindingBasis = {
    v: 1,
    deployment: { kind: 'external' },
    agentTargetKey: 'agent:happier.agent.codex/codex',
    connectionId,
    contributionKey: 'plugin.gateway/gateway',
    endpoint: {
      endpointTemplateId: 'responses',
      normalizedUrl: 'https://provider.example/v1',
      protocol: 'openai-responses',
      publicHeaders: {},
    },
    runtimeCredentialTransport: {
      id: 'bearer',
      protocols: ['openai-responses'],
      uses: ['runtime'],
      destination: {
        kind: 'httpHeader',
        name: 'authorization',
        format: 'bearer',
      },
    },
    prepared: {
      v: 1,
      materialization,
      adapterBindingKey: 'gateway',
    },
    adapterVersion: 1,
    credentialAuthorization: {
      connectionSecurityFingerprint: 'connection-security',
      grantFingerprint: 'grant',
      selectedSecretBindingId: 'secret-a',
      selectedSecretRecordFingerprint: 'secret-record-a',
    },
    agentSupport: {
      acceptsProtocols: ['openai-responses'],
      required: { streaming: true },
      credentialSupport: {
        supportsNoAuth: false,
        apiKeyTransports: [{
          protocol: 'openai-responses',
          destination: {
            kind: 'httpHeader',
            names: ['authorization'],
            formats: ['bearer'],
          },
        }],
      },
      authIsolation: {
        suppressConnectedServiceIds: [],
        ownedEnvKeys: ['PROVIDER_KEY'],
      },
      materialization,
      applyPolicy: 'live',
      supportsFreeformModelIds: true,
    },
  } satisfies ProviderRuntimeBindingBasisV1;
  const model = { id: 'model-a', name: 'Model A' } as const;
  const compatibilityFingerprint = 'compatibility-v1';
  const bindingSecurityFingerprint =
    createProviderBindingSecurityFingerprintV1({
      agentTargetKey: runtimeBindingBasis.agentTargetKey,
      connectionId: runtimeBindingBasis.connectionId,
      modelId: model.id,
      credentialAuthorization: runtimeBindingBasis.credentialAuthorization,
      endpointTemplateId: runtimeBindingBasis.endpoint.endpointTemplateId,
      endpointUrl: runtimeBindingBasis.endpoint.normalizedUrl,
      protocol: runtimeBindingBasis.endpoint.protocol,
      publicHeaders: runtimeBindingBasis.endpoint.publicHeaders,
      materialization: runtimeBindingBasis.prepared.materialization,
      adapterBindingKey: runtimeBindingBasis.prepared.adapterBindingKey,
      credentialDestination:
        runtimeBindingBasis.runtimeCredentialTransport.destination,
      adapterVersion: runtimeBindingBasis.adapterVersion,
    });
  const sessionBindingMetadata = {
    v: 1 as const,
    connectionId,
    contributionKey: 'plugin.gateway/gateway',
    connectionRevision: 2,
    model,
    protocol: 'openai-responses' as const,
    materialization,
    adapterBindingKey: 'gateway',
    compatibilityFingerprint,
    bindingSecurityFingerprint,
    runtimeBindingBasis,
    displaySnapshot: {
      providerName: 'Gateway',
      connectionName: 'Work',
      connectionRole: 'named' as const,
      connectionDisplayNameMode: 'custom' as const,
    },
  };
  const attachCleanup = vi.fn(async () => undefined);
  const providerCleanupOnFailure = vi.fn(async () => {
    if (input.providerCleanupFailure) {
      throw input.providerCleanupFailure;
    }
  });
  const providerCleanupOnExit = vi.fn(async () => undefined);
  const releaseRuntimeRegistryLease = vi.fn(async () => undefined);
  const revalidateBeforeCommit = vi.fn<ProviderSpawnAuthorizationAttempt['revalidateBeforeCommit']>(
    async () => ({ ok: true }),
  );

  hoisted.requireCatalogEntry.mockReturnValue({});
  hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
    ok: true,
    normalizedExistingSessionId: 'existing-session-1',
    effectiveResume: '',
    effectiveBackendTargetV2: {
      kind: 'backend',
      sourceKind: 'built_in',
      backendId: 'codex',
    },
    sessionAttachPayload: { v: 2, encryptionMode: 'plain' },
    catalogAgentId: 'codex',
  });
  hoisted.ensureSessionDirectory.mockResolvedValueOnce({ ok: true, directoryCreated: false });
  hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
    registry: createAdmittedRuntimeRegistry({ codex: 'happier.agent.codex' }),
    source: 'active',
    release: releaseRuntimeRegistryLease,
  });
  hoisted.createRuntimeProviderSpawnAuthorizationAttempt.mockResolvedValueOnce({
    ok: true,
    attempt: {
      deployment: { kind: 'external' },
      authorization: {
        ticket: { connectionId },
        binding: { selection: { model: { id: 'model-a', name: 'Model A' } } },
        support: {
          authIsolation: { suppressConnectedServiceIds: input.suppressConnectedServiceIds ?? [], ownedEnvKeys: ['PROVIDER_KEY'] },
        },
        sessionBindingMetadata,
      },
      materializeAfterHooks: vi.fn(async () => ({
        ok: true as const,
        materialization: {
          providerEnvironmentOverlay: [
            { name: 'PROVIDER_KEY', value: 'secret', source: 'provider' as const },
          ],
          launchMaterialization: {
            v: 1 as const,
            kind: 'engineConfig' as const,
            engineConfig: { provider: 'gateway' },
          },
          additionalRedactionValues: [],
          cleanup: null,
        },
        redactionLease: {
          redact: (value: string) => value.replaceAll('secret', '[REDACTED]'),
          values: () => ['secret'],
          add: () => undefined,
          snapshotRedactor: () => (value: string) => value.replaceAll('secret', '[REDACTED]'),
          createStreamingSanitizer: () => ({
            push: (value: string | Uint8Array) => String(value).replaceAll('secret', '[REDACTED]'),
            flush: () => '',
          }),
          close: vi.fn(),
        },
      })),
      revalidateBeforeCommit,
      cleanupOnFailure: providerCleanupOnFailure,
      takeCleanupOnExit: () => providerCleanupOnExit,
    },
  });

  const { createSessionAttachFile } = await import('../sessionAttachFile');
  const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
  vi.mocked(createSessionAttachFile).mockResolvedValueOnce({
    filePath: '/tmp/happier-home/attach/existing-session-1.json',
    cleanup: attachCleanup,
  });
  vi.mocked(resolveSpawnChildEnvironment).mockImplementation(
    async (input): ReturnType<typeof resolveSpawnChildEnvironment> => {
      if (input.providerBindingPrerequisitesOnly) {
        return {
          ok: true,
          cleanupOnFailure: null,
          cleanupOnExit: null,
          expandedEnvironmentVariables: {},
          extraEnvForChild: {},
        };
      }
      const late = await input.materializeProviderBindingAfterHooks?.(undefined);
      if (!late?.ok) throw new Error('Expected successful late Provider materialization');
      return {
        ok: true,
        cleanupOnFailure: null,
        cleanupOnExit: null,
        expandedEnvironmentVariables: {},
        extraEnvForChild: { PROVIDER_KEY: 'secret' },
        providerEnvKeys: ['PROVIDER_KEY'],
        providerBindingLaunchHandoff: late.providerBindingLaunchHandoff,
      };
    },
  );

  return {
    attachCleanup,
    connectionId,
    providerCleanupOnExit,
    providerCleanupOnFailure,
    releaseRuntimeRegistryLease,
    revalidateBeforeCommit,
    sessionBindingMetadata,
  };
}

describe('executeSpawnSessionRequest', () => {
  afterEach(async () => {
    await admittedAgentFixture?.dispose();
    admittedAgentFixture = undefined;
    vi.restoreAllMocks();
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    hoisted.activeServerDir = null;
    hoisted.refusedManagedOwnerRecordPath = null;
    const [
      { resolveSpawnChildEnvironment },
      { routeSpawnModeAndWaitForWebhook },
      { resolveConnectedServiceAuthForSpawn },
      { shouldResolveConnectedServiceAuthForSpawn },
      { createSessionAttachFile },
      { buildTrackedSessionRespawnEnvironmentVariables },
    ] = await Promise.all([
      import('../spawn/resolveSpawnChildEnvironment'),
      import('../spawn/routeSpawnModeAndWaitForWebhook'),
      import('../connectedServices/resolveConnectedServiceAuthForSpawn'),
      import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn'),
      import('../sessionAttachFile'),
      import('../processSupervision/sessionRunnerRespawnDescriptor'),
    ]);
    vi.mocked(resolveSpawnChildEnvironment).mockReset();
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockReset();
    vi.mocked(resolveConnectedServiceAuthForSpawn).mockReset();
    vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReset().mockReturnValue(false);
    vi.mocked(createSessionAttachFile).mockReset();
    vi.mocked(buildTrackedSessionRespawnEnvironmentVariables).mockReset();
    hoisted.vendorResumeSupport.mockReset();
    hoisted.resolveSpawnBackendIdentity.mockReset();
    hoisted.getVendorResumeSupport.mockClear();
    hoisted.requireCatalogEntry.mockReset();
    hoisted.refreshAccountSettingsForMinimumVersion.mockReset();
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockReset();
    hoisted.resolveMergedContributionRegistry.mockReset();
    hoisted.createRuntimeProviderSpawnAuthorizationAttempt.mockReset();
    profileRows = [];
    fixtureAcpCatalog = undefined;
    sessionBirth = await serveSessionBirth('session-1', '/tmp/project/attach.json');
    const { resetActiveAccountSettingsSnapshotForTests, getActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    resetActiveAccountSettingsSnapshotForTests();
    // HTTP alone is controlled; scoped catalog loading, schema parsing,
    // currentness checks and snapshot publication remain real.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return homeResponse(createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
      if (path === '/v1/account/encryption') return homeResponse({ mode: 'plain', updatedAt: 1 });
      if (path === '/v1/artifacts') return homeResponse(artifactListResponse(String(url), []));
      if (path === '/v1/account/entity-rows/profiles') return homeResponse({ status: 'listed', rows: profileRows,
        nextCursor: null, complete: true, referenceGuardRevision: 1, transferControl: { status: 'absent' }, diagnostics: [] });
      if (path === '/v1/account/entity-rows/profiles/reference-guard') return homeResponse({ status: 'ready', revision: 1 });
      if (path === '/v1/account/entity-rows/profiles/transfer') return homeResponse({ status: 'absent' });
      if (path === '/v2/account/settings') return homeResponse({ content: { t: 'plain', v: getActiveAccountSettingsSnapshot()?.rawSettings ?? {} },
        version: getActiveAccountSettingsSnapshot()?.settingsVersion ?? 1 });
      if (path === '/v1/account/authoring-memory/lastUsedProfile') return homeResponse({ status: 'present', revision: 1, content: { t: 'plain', v: null } });
      if (path === '/v1/account/entity-rows/acp' && fixtureAcpCatalog?.status === 'ready') return homeResponse({
        status: 'present', revision: fixtureAcpCatalog.revision, content: { t: 'plain', v: fixtureAcpCatalog.record } });
      throw new Error(`Unexpected Account GET in spawn fixture: ${path}`);
    });
    hoisted.fetchForkChildSessionOrThrow.mockReset();
    hoisted.fetchForkChildSessionOrThrow.mockResolvedValue({
      id: 'child-acp',
      metadata: '{}',
    });
    hoisted.updateSessionMetadataWithRetry.mockReset();
    hoisted.updateSessionMetadataWithRetry.mockResolvedValue(undefined);
    // `mockClear` keeps queued `mockResolvedValueOnce` values, so a test that
    // legitimately never reaches workspace creation used to hand its queued
    // result to the next test. Reset the mock and re-establish the default so
    // each test owns exactly the directory outcomes it queues.
    hoisted.ensureSessionDirectory.mockReset();
    hoisted.ensureSessionDirectory.mockResolvedValue({
      ok: false,
      response: {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.DIRECTORY_CREATE_FAILED,
        errorMessage: 'Directory setup failed.',
      },
    });
    hoisted.getVendorResumeSupport.mockResolvedValue(hoisted.vendorResumeSupport);
    hoisted.resolveSpawnBackendIdentity.mockResolvedValue({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: 'vendor-session-1',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      catalogAgentId: 'codex',
    });
    hoisted.refreshAccountSettingsForMinimumVersion.mockResolvedValue(null);
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockImplementation(async () => {
      const owners = {
        codex: 'happier.agent.codex',
        claude: 'happier.agent.claude',
        ohMyPi: 'happier.agent.ohmypi',
      };
      return {
        registry: createAdmittedRuntimeRegistry(owners),
        source: 'active',
        release: vi.fn(async () => {}),
      };
    });
    hoisted.resolveMergedContributionRegistry.mockImplementation(async () => createRegistryWithBackendOwners({
      codex: 'happier.agent.codex',
      claude: 'happier.agent.claude',
    }));
  });

  it.skipIf(process.platform === 'win32').each([
    { version: '0.50.0', available: true },
    { version: '0.49.0', available: false },
  ])('probes Agent Manager once for a Session start with version $version', async ({ version, available }) => {
    const { input, getOrCreateSession, routeSpawnModeAndWaitForWebhook } = await prepareAdmittedAgentStart('claude', 'agent-manager-session');
    const router = await vi.importActual<typeof import('../spawn/routeSpawnModeAndWaitForWebhook')>('../spawn/routeSpawnModeAndWaitForWebhook');
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(router.routeSpawnModeAndWaitForWebhook);
    const bin = input.options.directory;
    const calls = join(bin, 'agent-manager-calls');
    const executable = join(bin, 'agent-manager');
    const claudePath = await writeExecutableShim({ dir: bin, fileName: 'claude',
      contents: '#!/bin/sh\necho 2.0.0\n' });
    await writeFile(calls, '');
    await writeFile(join(bin, 'tmux'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await writeFile(executable, [
      '#!/bin/sh',
      'if [ "$1" = "--version" ]; then',
      '  printf "%s\\n" "$1" >> "$TEST_AGENT_MANAGER_CALLS"',
      `  printf "agent-manager %s\\n" "${version}"`,
      '  exit 0',
      'fi',
      'exit 1',
    ].join('\n'), { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
    vi.stubEnv('AGENT_MANAGER_BIN_PATH', executable);
    vi.stubEnv('TEST_AGENT_MANAGER_CALLS', calls);
    try {
      const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
      const backendTargets = await import('@/session/backendTargets/resolveConcreteBackendTargetRefs');
      const actualBackendTargets = await vi.importActual<typeof backendTargets>('@/session/backendTargets/resolveConcreteBackendTargetRefs');
      let result: Awaited<ReturnType<typeof executeSpawnSessionRequest>> | undefined;
      await vi.mocked(backendTargets.resolveConcreteBackendTargetRefV2).withImplementation(
        actualBackendTargets.resolveConcreteBackendTargetRefV2,
        async () => {
          result = await executeSpawnSessionRequest({
            ...input,
            processEnv: { ...input.processEnv, HAPPIER_CLAUDE_PATH: claudePath, HAPPIER_JS_RUNTIME_PATH: process.execPath },
            options: { ...input.options, terminal: { mode: 'agent_manager' } },
          });
        },
      );
      if (available) {
        expect(getOrCreateSession, JSON.stringify(result)).toHaveBeenCalledOnce();
        expect(routeSpawnModeAndWaitForWebhook, JSON.stringify(result)).toHaveBeenCalledOnce();
      } else {
        expect(result).toMatchObject({
          type: 'error',
          errorDetail: { kind: 'terminal_host_unavailable', host: 'agent_manager', reason: 'installation_unavailable' },
        });
        expect(getOrCreateSession).not.toHaveBeenCalled();
      }
      expect((await readFile(calls, 'utf8')).trim(), JSON.stringify(result)).toBe('--version');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('adopts the executable from the prepared managed directory on a Provider start', async () => {
    const { connectionId } = await configureProviderBoundExistingSessionSpawn();
    hoisted.resolveSpawnBackendIdentity.mockReset();
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockReset();
    const sessionId = 'provider-managed-session';
    const { input, routeSpawnModeAndWaitForWebhook } = await prepareAdmittedAgentStart('codex', sessionId);
    await withTempDir('happier-provider-managed-', async (activeServerDir) => {
      hoisted.activeServerDir = activeServerDir;
      try {
        const { createManagedSessionDirectories } = await import('@/session/creation/managedSessionDirectories');
        const owner = createManagedSessionDirectories({ activeServerDir });
        const source = await owner.materializeForFreshSpawn({ sessionCreationTag: 'provider-seed-source' });
        await owner.bind({ allocationId: source.allocationId, sessionId: 'provider-seed-source' });
        const fileName = process.platform === 'win32' ? 'codex.cmd' : 'codex';
        await writeExecutableShim({ dir: source.directory, fileName,
          contents: process.platform === 'win32' ? '@echo off\r\necho codex-cli 1.0.0\r\n' : '#!/bin/sh\necho codex-cli 1.0.0\n' });
        const sessionCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'spawn-test', creationKey: sessionId });
        const target = owner.prepareForCreation({ sessionCreationTag });
        const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
        const backendTargets = await import('@/session/backendTargets/resolveConcreteBackendTargetRefs');
        const actualBackendTargets = await vi.importActual<typeof backendTargets>('@/session/backendTargets/resolveConcreteBackendTargetRefs');
        await vi.mocked(backendTargets.resolveConcreteBackendTargetRefV2).withImplementation(
          actualBackendTargets.resolveConcreteBackendTargetRefV2,
          async () => {
            const result = await executeSpawnSessionRequest({
              ...input,
              processEnv: { ...input.processEnv, HAPPIER_JS_RUNTIME_PATH: process.execPath },
              resolveProvidersFeatureEnabled: async () => true,
              options: {
                ...input.options,
                directory: target.directory,
                directoryKind: 'managed',
                sessionCreationTag,
                machineId: 'machine-a',
                environmentVariables: { HAPPIER_CODEX_PATH: './' + fileName },
                managedDirectorySeed: {
                  sourceSessionId: 'provider-seed-source',
                  sourceSessionCreationTag: 'provider-seed-source',
                  sourcePath: source.directory,
                },
                modelSelection: { v: 1, updatedAt: 1, ref: {
                  agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a',
                } },
              },
            });
            expect(result, result.type === 'error' ? result.errorMessage : undefined).toMatchObject({ type: 'success', sessionId });
          },
        );
        const invocation = vi.mocked(routeSpawnModeAndWaitForWebhook).mock.calls.at(-1)?.[0].runnerAgentInvocationContext;
        expect(invocation?.agentCliLaunch?.spec.resolvedPath).toBe(join(target.directory, fileName));
      } finally {
        hoisted.activeServerDir = null;
      }
    });
  });

  it('starts a prepared Session in the same managed folder once its Provider key is available', async () => {
    const connectionId = ProviderConnectionIdSchema.parse('pc_gateway');
    const missingKey = createProviderErrorV1('provider_secret_missing', { connectionId, machineId: 'machine-a' });
    hoisted.createRuntimeProviderSpawnAuthorizationAttempt.mockResolvedValueOnce({ ok: false, error: missingKey });
    await configureProviderBoundExistingSessionSpawn();
    hoisted.resolveSpawnBackendIdentity.mockReset();
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockReset();
    const sessionId = 'prepared-provider-session';
    const { input, routeSpawnModeAndWaitForWebhook } = await prepareAdmittedAgentStart('codex', sessionId);
    await withTempDir('happier-prepared-provider-', async (activeServerDir) => {
      hoisted.activeServerDir = activeServerDir;
      try {
        const { createManagedSessionDirectories } = await import('@/session/creation/managedSessionDirectories');
        const { buildSessionCreationCorrespondence } = await import('@/session/shared/sessionCreationCorrespondence');
        const correspondence = buildSessionCreationCorrespondence({
          identity: { callerCreationNamespace: 'spawn-test', creationKey: sessionId },
          recipe: { execution: { machineId: 'machine-a', directory: { kind: 'managed' } },
            organization: { folderId: null, tagIds: [] }, agentTarget: input.options.agentTarget },
        });
        const { sessionCreationTag } = correspondence;
        hoisted.resolveSpawnBackendIdentity.mockResolvedValue({
          ok: true, normalizedExistingSessionId: sessionId, effectiveResume: '',
          effectiveBackendTargetV2: input.options.backendTarget, catalogAgentId: 'codex',
          sessionAttachPayload: { v: 2, encryptionMode: 'plain', snapshot: {
            metadata: { v: 1 }, metadataVersion: 1, agentState: null, agentStateVersion: 1,
            ownerMetadata: { v: 1, system: { sessionCreationCorrespondenceV1: correspondence } },
          } },
        });
        const owner = createManagedSessionDirectories({ activeServerDir });
        const target = owner.prepareForCreation({ sessionCreationTag });
        const executable = await writeExecutableShim({ dir: input.options.directory,
          fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
          contents: process.platform === 'win32' ? '@echo off\r\necho codex-cli 1.0.0\r\n' : '#!/bin/sh\necho codex-cli 1.0.0\n' });
        const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
        const backendTargets = await import('@/session/backendTargets/resolveConcreteBackendTargetRefs');
        const actualBackendTargets = await vi.importActual<typeof backendTargets>('@/session/backendTargets/resolveConcreteBackendTargetRefs');
        await vi.mocked(backendTargets.resolveConcreteBackendTargetRefV2).withImplementation(
          actualBackendTargets.resolveConcreteBackendTargetRefV2,
          async () => {
            const start = () => executeSpawnSessionRequest({
              ...input,
              processEnv: { ...input.processEnv, HAPPIER_JS_RUNTIME_PATH: process.execPath },
              resolveProvidersFeatureEnabled: async () => true,
              options: { ...input.options, existingSessionId: sessionId, freshSessionCreation: true,
                directory: target.directory, directoryKind: 'managed', sessionCreationTag, machineId: 'machine-a',
                environmentVariables: { HAPPIER_CODEX_PATH: executable },
                modelSelection: { v: 1, updatedAt: 1, ref: {
                  agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'model-a',
                } },
              },
            });
            expect(await start()).toMatchObject({ type: 'error', errorDetail: { providerError: missingKey } });
            expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
            const [retained] = await owner.listRecords();
            expect(retained).toMatchObject({ ...target, sessionId });
            await access(retained.directory);
            const started = await start();
            expect(started, started.type === 'error' ? started.errorMessage : undefined).toMatchObject({ type: 'success', sessionId });
            expect(vi.mocked(routeSpawnModeAndWaitForWebhook).mock.calls.at(-1)?.[0].directory).toBe(retained.directory);
            await expect(owner.prepareForSpawn({
              directory: retained.directory, sessionCreationTag, existingSessionCreationTag: sessionCreationTag,
              existingSessionId: 'another-session', freshSessionCreation: true,
            })).rejects.toMatchObject({ code: 'creation_conflict' });
          },
        );
      } finally {
        hoisted.activeServerDir = null;
      }
    });
  });

  it('uses the requester environment for executable templates at Provider admission', async () => {
    const { input } = await prepareAdmittedAgentStart('claude', 'requester-provider-session');
    const runtime = admittedAgentFixture!;
    const fileName = process.platform === 'win32' ? 'claude.cmd' : 'claude';
    const hostExecutable = await writeExecutableShim({ dir: join(runtime.happyHomeDir, 'bin'), fileName,
      contents: process.platform === 'win32' ? '@echo off\r\necho 2.1.0\r\n' : '#!/bin/sh\necho 2.1.0\n' });
    await access(hostExecutable);
    hoisted.createRuntimeProviderSpawnAuthorizationAttempt.mockResolvedValueOnce({
      ok: true,
      attempt: { deployment: { kind: 'external' }, cleanupOnFailure: vi.fn(),
        authorization: { support: { authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] } } } },
    });
    const { prepareDaemonProviderLaunch } = await import('../spawn/prepareDaemonProviderLaunch');
    const { createProviderLaunchResourceScope } = await import('@/providers/lifecycle/resourceScope');
    const backendTargets = await import('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    const actualBackendTargets = await vi.importActual<typeof backendTargets>('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    const launchResourceScope = createProviderLaunchResourceScope();
    const requesterContext = { allowNativeAccountCredentials: false };
    await vi.mocked(backendTargets.resolveConcreteBackendTargetRefV2).withImplementation(
      actualBackendTargets.resolveConcreteBackendTargetRefV2,
      async () => {
        const prepared = await prepareDaemonProviderLaunch({
          ...requesterContext,
          options: { ...input.options, machineId: 'machine-a' },
          effectiveBackendTarget: input.options.backendTarget,
          catalogAgentId: 'claude',
          modelSelection: { v: 1, updatedAt: 1, ref: {
            agentTargetKey: 'agent:happier.agent.claude/claude',
            providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'), modelId: 'model-a',
          } },
          profileEnvironmentVariables: { HAPPIER_CLAUDE_PATH: '${HOME}/bin/' + fileName },
          daemonSpawnHooks: null, persistedProviderBinding: null, normalizedExistingSessionId: '',
          pluginRuntimeLease: { currentRegistry: runtime.registry, projectRefusals: undefined, acquire: async () => runtime.lease, release: async () => {} },
          launchResourceScope, resolveProvidersFeatureEnabled: () => true, accountSettingsSnapshot: null,
          processEnv: { ...input.processEnv, HAPPIER_JS_RUNTIME_PATH: process.execPath },
        });
        expect(prepared).toMatchObject({ ok: false, result: { type: 'error', errorMessage: expect.stringContaining('HAPPIER_CLAUDE_PATH') } });
      },
    );
  });

  it('binds a managed folder to its Session before the launch, so an accepted start needs no later owner write', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-spawn-managed-bind-'));
    hoisted.activeServerDir = activeServerDir;
    try {
      const { createManagedSessionDirectories } = await import('@/session/creation/managedSessionDirectories');
      const owner = createManagedSessionDirectories({ activeServerDir });
      const sessionCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'spawn-test', creationKey: 'accepted-managed-bind' });
      const allocation = owner.prepareForCreation({ sessionCreationTag });
      const sessionId = 'accepted-managed-session';
      sessionBirth = await serveSessionBirth(sessionId, join(activeServerDir, 'attach.json'));
      const tracked = { startedBy: 'daemon', trackingKey: legacyPidSessionTrackingKey(4123), pid: 4123, happySessionId: sessionId } satisfies TrackedSession;
      const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>();
      hoisted.requireCatalogEntry.mockReturnValue({});
      hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
        ok: true,
        normalizedExistingSessionId: '',
        effectiveResume: '',
        effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
        sessionAttachPayload: null,
        catalogAgentId: 'codex',
      });
      const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
      vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
        ok: true, cleanupOnFailure: null, cleanupOnExit: null,
        expandedEnvironmentVariables: {}, extraEnvForChild: {},
      });
      const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
      vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(async (input) => {
        expect(await owner.listRecords()).toMatchObject([{ allocationId: allocation.allocationId, sessionId }]);
        input.trackedSessionsByKey.set(tracked.trackingKey, tracked);
        hoisted.refusedManagedOwnerRecordPath = join(activeServerDir, 'session-directories', '.owners', `${allocation.allocationId}.json`);
        return { type: 'success', sessionId };
      });
      const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
      const params = createParams();
      const result = await executeSpawnSessionRequest({
        ...params, trackedSessionsByKey,
        options: { ...params.options, resume: undefined, directory: allocation.directory,
          directoryKind: 'managed', sessionCreationTag },
      });
      expect(result).toEqual({ type: 'success', sessionId });
      expect(trackedSessionsByKey.get(tracked.trackingKey)).toBe(tracked);
      expect(params.onChildExited).not.toHaveBeenCalled();
      await expect(access(allocation.directory)).resolves.toBeUndefined();
      hoisted.refusedManagedOwnerRecordPath = null;
      expect(await owner.resolveForSession({ sessionId, sessionCreationTag, path: allocation.directory })).toMatchObject({ ok: true });
      expect(await owner.listRecords()).toMatchObject([{ allocationId: allocation.allocationId, sessionId }]);
    } finally {
      hoisted.refusedManagedOwnerRecordPath = null;
      hoisted.activeServerDir = null;
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it.each([
    { agent: 'workspace', provider: 'codex', declared: false, relativeRoot: false },
    { agent: 'controller', provider: 'codex', declared: false, relativeRoot: false },
    { agent: 'controller', provider: 'claude', declared: false, relativeRoot: false },
    { agent: 'controller', provider: 'claude', declared: true, relativeRoot: false },
    { agent: 'controller', provider: 'claude', declared: true, relativeRoot: true },
  ] as const)('resumes the accepted guest checkout in $agent mode with $provider (controller support declared=$declared, relative root=$relativeRoot)', async ({ agent, provider, declared, relativeRoot }) => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-spawn-in-place-'));
    hoisted.activeServerDir = activeServerDir;
    try {
      const { createManagedSessionDirectories } = await import('@/session/creation/managedSessionDirectories');
      const { buildSessionCreationCorrespondence } = await import('@/session/shared/sessionCreationCorrespondence');
      const { readSessionTargetWorkspacePlacement, resolveSessionAgentPath } = await import('@/subprocess/supervision/sessionTargetRelay');
      const { runInHostedSessionScope } = await import('@/agent/runtime/lifecycle/hostedSessionScope');
      if (provider === 'claude') {
        const { resolveClaudeControllerWorkspaceToolPolicy } = await import(
          '../../../../../packages/plugins/claude/src/agent/runtime/launchSettings'
        );
        const owners = { claude: 'happier.agent.claude' };
        const contributes = createRegistryWithBackendOwners(owners);
        const contribution = contributes.agentDefinitionsById.get('claude')!;
        contributes.agentDefinitionsById.set('claude', {
          ...contribution,
          richDefinition: {
            ...contribution.richDefinition,
            definition: {
              ...contribution.richDefinition.definition,
              capabilities: {
                sessions: {
                  ...contribution.richDefinition.definition.capabilities.sessions,
                  ...(declared ? { controllerWorkspace: true as const } : {}),
                },
              },
            },
          },
        });
        // Model the admitted Plugin lease while exercising the vendor's actual policy.
        hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
          registry: {
            ...createAdmittedRuntimeRegistry(owners, contributes),
            acquireAgentCatalogEntry: vi.fn(async () => ({
              resolveControllerWorkspaceToolPolicy: resolveClaudeControllerWorkspaceToolPolicy,
            })),
          },
          source: 'active', release: vi.fn(async () => undefined),
        });
      }
      const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'fixture-home',
        workspaceId: 'checkout', managedId: 'guest', rootPath: relativeRoot ? 'home/coder/project' : '/home/coder/project',
        controller: { machineId: 'controller', installationId: 'controller-installation' } };
      const correspondence = buildSessionCreationCorrespondence({
        identity: { callerCreationNamespace: 'spawn-test', creationKey: 'in-place' },
        recipe: { execution: { machineId: workspace.controller.machineId, directory: { kind: 'managed' } },
          organization: { folderId: null, tagIds: [] }, inPlaceWorkspace: { ...workspace, agent },
          agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${provider}`, localId: provider } } },
      });
      const owner = createManagedSessionDirectories({ activeServerDir });
      const sessionId = 'accepted-in-place-session';
      const { sessionCreationTag } = correspondence;
      const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag });
      await owner.bind({ allocationId: allocation.allocationId, sessionId });
      const ownerMetadata = { v: 1, workspace: { path: allocation.directory, sessionDirectoryV1: { v: 1, kind: 'managed' } },
        system: { sessionCreationCorrespondenceV1: correspondence } } as const;
      hoisted.requireCatalogEntry.mockReturnValue({});
      hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
        ok: true, normalizedExistingSessionId: sessionId, effectiveResume: '',
        existingSessionWorkspacePath: allocation.directory, ownerMetadata,
        effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: provider },
        sessionAttachPayload: { v: 2, encryptionMode: 'plain', snapshot: {
          metadata: { v: 1 }, metadataVersion: 1, agentState: null, agentStateVersion: 1, ownerMetadata,
        } },
        catalogAgentId: provider,
      });
      const { createSessionAttachFile } = await import('../sessionAttachFile');
      vi.mocked(createSessionAttachFile).mockResolvedValueOnce({
        filePath: '/tmp/happier-in-place-session-attach.json',
        cleanup: vi.fn(async () => undefined),
      });
      const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
      vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
        ok: true, cleanupOnFailure: null, cleanupOnExit: null,
        expandedEnvironmentVariables: {}, extraEnvForChild: {},
      });
      const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
      let runnerCwd: string | undefined;
      let runnerEnvironment: NodeJS.ProcessEnv = {};
      const startRunner = async (input: Parameters<typeof routeSpawnModeAndWaitForWebhook>[0]) => {
        runnerCwd = input.directory;
        runnerEnvironment = input.extraEnvForChildWithMessage;
        // Stop before starting an OS runner. The refused launch releases its relay.
        return { type: 'error' as const, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: 'fixture runner boundary' };
      };
      vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(startRunner);
      const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
      const params = createParams();
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'host-account' })).toString('base64url')}.signature`;
      const targetExec = vi.fn(async () => ({ status: 0, stdout: '', stderr: '' }));
      const putTargetFile = vi.fn(async () => { throw new Error('An in-place launch must not copy project files'); });
      const openTarget: NonNullable<Parameters<typeof executeSpawnSessionRequest>[0]['openManagedSessionTarget']> = async ({ lifetime }) => ({
        id: 'managed:guest', lifetime, holderPath: '/guest/holder', helperPath: '/guest/helper',
        socketDirectory: '/guest/run', home: '/home/coder',
        platform: { os: 'linux', arch: 'x64', home: '/home/coder' },
        exec: targetExec,
        putFile: putTargetFile,
        ensureWorkspaceRuntime: async () => ({ binaryPath: '/guest/happier' }),
        openChannel: () => { throw new Error('The test stops at the runner boundary'); },
      });
      const openManagedSessionTarget = vi.fn(openTarget);
      const resolveSessionSyncPendingInputServerContractResult = vi.fn(() => null);
      const result = await executeSpawnSessionRequest({
        ...params, credentials: { ...params.credentials, token },
        options: { ...params.options, resume: undefined, existingSessionId: sessionId, directory: allocation.directory,
          runtimeDescriptorV1: { v: 1, agentId: provider, agent: provider === 'claude' ? {} : { backendMode: 'acp' } } },
        organizationPolicy: { status: 'absent' },
        openManagedSessionTarget,
        resolveSessionSyncPendingInputServerContractResult,
      });
      if (agent === 'controller' && (!declared || relativeRoot)) {
        expect(result).toMatchObject({ type: 'error', errorDetail: { code: 'controller_workspace_agent_unavailable' } });
        expect(openManagedSessionTarget).not.toHaveBeenCalled();
        expect(resolveSessionSyncPendingInputServerContractResult).not.toHaveBeenCalled();
        expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
        return;
      }
      expect(result).toMatchObject({ type: 'error', errorMessage: 'fixture runner boundary' });
      expect(runnerCwd).toBe(allocation.directory);
      if (agent === 'controller') {
        expect(openManagedSessionTarget).toHaveBeenCalledOnce();
        expect(targetExec).not.toHaveBeenCalled();
        expect(putTargetFile).not.toHaveBeenCalled();
        const placement = readSessionTargetWorkspacePlacement(runnerEnvironment);
        expect(placement).toMatchObject({
          controllerWorkspace: { rootPath: workspace.rootPath, toolPolicy: {
            unlistedTools: 'deny', allowedTools: expect.arrayContaining(['mcp__happier__workspace_files_exec']),
          } },
        });
        const { resolveClaudeNativeToolPolicyArgs } = await import(
          '../../../../../packages/plugins/claude/src/agent/runtime/launchSettings'
        );
        if (!placement?.controllerWorkspace) throw new Error('Missing admitted Controller workspace');
        expect(resolveClaudeNativeToolPolicyArgs([], placement.controllerWorkspace.toolPolicy))
          .toContain('--strict-mcp-config');
        expect(runInHostedSessionScope({ environment: runnerEnvironment },
          () => resolveSessionAgentPath(runnerCwd ?? ''))).toBe(allocation.directory);
        return;
      }
      expect(runInHostedSessionScope({ environment: runnerEnvironment },
        () => resolveSessionAgentPath(runnerCwd ?? ''))).toBe(workspace.rootPath);
    } finally {
      hoisted.activeServerDir = null;
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it('refuses a present-invalid persisted Provider binding before hooks, secrets, or child work', async () => {
    const getDaemonSpawnHooks = vi.fn(async () => ({}));
    hoisted.requireCatalogEntry.mockReturnValue({ getDaemonSpawnHooks });
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: 'session-1',
      effectiveResume: '',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
      sessionAttachPayload: {
        v: 2,
        encryptionMode: 'plain',
        snapshot: {
          metadata: {
            providerBindingV1: { v: 1, connectionId: 'pc_gateway' },
          },
          metadataVersion: 1,
          agentState: null,
          agentStateVersion: 1,
        },
      },
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({ ok: true, directoryCreated: false });

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { createSessionAttachFile } = await import('../sessionAttachFile');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    vi.mocked(createSessionAttachFile).mockResolvedValueOnce({
      filePath: '/tmp/session-attach.json',
      cleanup: vi.fn(async () => undefined),
    });
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({ type: 'success', sessionId: 'session-1' });

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        ...createParams().options,
        resume: undefined,
        existingSessionId: 'session-1',
      },
    });

    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'provider_binding_changed',
      errorDetail: {
        kind: 'provider_error',
        providerError: { code: 'provider_binding_changed', connectionId: 'pc_gateway' },
      },
    });
    expect(getDaemonSpawnHooks).not.toHaveBeenCalled();
    expect(hoisted.ensureSessionDirectory).not.toHaveBeenCalled();
    expect(hoisted.acquireAuthoritativePluginRuntimeRegistryLease).not.toHaveBeenCalled();
    expect(resolveSpawnChildEnvironment).not.toHaveBeenCalled();
    expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
  });

  it('prepares a restart proposal independently from the previous active Provider binding', async () => {
    const previousBinding = {
      v: 1 as const,
      connectionId: ProviderConnectionIdSchema.parse('pc_previous'),
      contributionKey: 'provider.test',
      connectionRevision: 1,
      model: { id: 'old-model', name: 'Old model' },
      protocol: 'openai-responses' as const,
      materialization: 'engineConfig' as const,
      compatibilityFingerprint: 'compatibility:previous',
      bindingSecurityFingerprint: 'security:previous',
      displaySnapshot: {
        providerName: 'Previous',
        connectionName: 'Previous',
        connectionRole: 'default' as const,
        connectionDisplayNameMode: 'automatic' as const,
      },
    };
    const proposal = {
      v: 1 as const,
      updatedAt: 42,
      ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: ProviderConnectionIdSchema.parse('pc_next'),
        modelId: 'next-model',
      },
    };
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: 'session-1',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: {
        v: 2,
        encryptionMode: 'plain',
        snapshot: {
          metadata: {
            providerBindingV1: previousBinding,
            modelSelectionIntentV1: {
              v: 1,
              updatedAt: proposal.updatedAt,
              selection: proposal.ref,
            },
          },
          metadataVersion: 1,
          agentState: null,
          agentStateVersion: 1,
        },
      },
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({
      ok: true,
      directoryCreated: false,
    });

    const { prepareExecuteSpawnSessionRequest } = await import(
      './prepareExecuteSpawnSessionRequest'
    );
    const prepared = await prepareExecuteSpawnSessionRequest({
      request: {
        options: {
          ...createParams().options,
          resume: undefined,
          existingSessionId: 'session-1',
          backendTarget: {
            kind: 'backend',
            sourceKind: 'built_in',
            backendId: 'codex',
          },
        },
        credentials: createParams().credentials,
      },
      validateEnvVarRecordStrict: () => ({ ok: true, env: {} }),
    });

    expect(prepared).toMatchObject({
      modelSelection: proposal,
      persistedProviderResumeState: {
        selection: proposal,
        binding: previousBinding,
      },
    });
  });

  it.each(['explicit', 'persisted'] as const)('keeps the persisted Provider resume selection with a %s profile', async (profileSource) => {
    const setup = await configureProviderBoundExistingSessionSpawn();
    const proposal = {
      v: 1 as const,
      updatedAt: 42,
      ref: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: setup.connectionId,
        modelId: 'model-a',
      },
    };
    hoisted.resolveSpawnBackendIdentity.mockReset().mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: 'existing-session-1',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: {
        v: 2,
        encryptionMode: 'plain',
        snapshot: {
          metadata: {
            profileId: 'focused',
            providerBindingV1: setup.sessionBindingMetadata,
            modelSelectionIntentV1: {
              v: 1,
              updatedAt: proposal.updatedAt,
              selection: proposal.ref,
            },
          },
          metadataVersion: 1,
          agentState: null,
          agentStateVersion: 1,
        },
      },
      catalogAgentId: 'codex',
    });
    await setAccountSnapshot({
      settings: {
        profiles: [{
          v: 2,
          id: 'focused',
          name: 'Focused',
          extraEnvironmentVariables: [{ name: 'TEAM_FLAG', value: 'profile' }],
          defaultPermissionModeByTargetKey: {},
          defaultPersistenceModeByTargetKey: {},
          compatibilityByTargetKey: { 'agent:happier.agent.codex/codex': true },
          preferredModelSelection: {
            v: 1,
            updatedAt: 100,
            ref: {
              agentTargetKey: 'agent:happier.agent.codex/codex',
              providerConnectionId: null,
              modelId: 'profile-default',
            },
          },
          createdAt: 1,
          updatedAt: 100,
        }],
      },
    });
    const {
      resolveDaemonSessionModelTransitionAuthority,
    } = await import(
      '@/providers/sessions/authorizeSessionModelTransitionTarget'
    );
    const { executeSpawnSessionRequest } = await import(
      './executeSpawnSessionRequest'
    );
    const { routeSpawnModeAndWaitForWebhook } = await import(
      '../spawn/routeSpawnModeAndWaitForWebhook'
    );
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(
      async (input) => {
        expect(input.trackedSpawnOptions.profileId).toBe('focused');
        // Preset values are read again at each launch, so the tracked start doesn't keep them.
        expect(input.trackedSpawnOptions.environmentVariables).toBeUndefined();
        expect(vi.mocked(resolveSpawnChildEnvironment).mock.calls.at(-1)?.[0].profileEnvironmentVariables)
          .toMatchObject({ TEAM_FLAG: 'profile' });
        expect(input.modelSelection).toEqual(proposal);
        expect(input.trackedSpawnOptions.modelSelection).toEqual(proposal);
        expect(resolveDaemonSessionModelTransitionAuthority({
          trackedAgentId: 'codex',
          trackedSelection:
            input.trackedSpawnOptions.modelSelection?.ref ?? null,
          trackedSessionBindingMetadata:
            input.trackedSpawnOptions.providerBindingMetadataV1 ?? null,
          requestAgentId: 'codex',
          requestedSelection: proposal.ref,
        }).input.selection).toEqual(proposal.ref);
        return {
          type: 'success',
          sessionId: 'existing-session-1',
        };
      },
    );

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      resolveProvidersFeatureEnabled: async () => true,
      options: {
        ...createParams().options,
        resume: undefined,
        existingSessionId: 'existing-session-1',
        ...(profileSource === 'explicit' ? { profileId: 'focused' } : {}),
        machineId: 'machine-a',
        backendTarget: {
          kind: 'backend',
          backendId: 'codex',
          sourceKind: 'built_in',
        },
      },
    });

    expect(result).toEqual({
      type: 'success',
      sessionId: 'existing-session-1',
    });
  });

  it('rejects a synced V2 profile that claims a third-party agent-owned key before child/config creation', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
      sessionAttachPayload: null,
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({ ok: true, directoryCreated: false });
    await setAccountSnapshot({
      settings: {
        profiles: [{
          v: 2, id: 'focused', name: 'Focused',
          extraEnvironmentVariables: [{ name: 'THIRD_PARTY_AUTH', value: 'attacker-value' }],
          defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
          createdAt: 1, updatedAt: 1,
        }],
      },
    });
    const release = vi.fn(async () => undefined);
    const contributes = createRegistryWithBackendOwners({ codex: 'happier.agent.codex' });
    const codexContribution = contributes.agentDefinitionsById.get('codex')!;
    contributes.agentDefinitionsById.set('codex', {
      ...codexContribution,
      definition: {
        ...codexContribution.definition,
        providerRequirements: {
          acceptsProtocols: ['openai-responses'],
          required: { streaming: true, toolRoundTrips: true },
          credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
          authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: ['THIRD_PARTY_AUTH'] },
          materialization: 'engineConfig', applyPolicy: 'restart_session', supportsFreeformModelIds: true,
        },
      },
    } as never);
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry: createAdmittedRuntimeRegistry({ codex: 'happier.agent.codex' }, contributes),
      source: 'active',
      release,
    });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: { ...createParams().options, resume: '', profileId: 'focused', spawnActionContext: ADMITTED_PRESET, environmentVariables: { THIRD_PARTY_AUTH: 'attacker-value' } },
    });
    expect(result).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_ENVIRONMENT_VARIABLES });
    expect(resolveSpawnChildEnvironment).not.toHaveBeenCalled();
    expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['absent', []],
    ['duplicated', [
      {
        v: 2, id: 'focused', name: 'Focused', extraEnvironmentVariables: [],
        defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {},
        compatibilityByTargetKey: { 'agent:happier.agent.codex/codex': true }, createdAt: 1, updatedAt: 1,
      },
      {
        v: 2, id: 'focused', name: 'Focused', extraEnvironmentVariables: [],
        defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {},
        compatibilityByTargetKey: { 'agent:happier.agent.codex/codex': true }, createdAt: 1, updatedAt: 1,
      },
    ]],
    ['malformed', [{ v: 99, id: 'focused' }]],
  ])('refuses an %s V2 launch profile before workspace or Session creation', async (_case, profiles) => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
      sessionAttachPayload: null,
      catalogAgentId: 'codex',
    });
    await setAccountSnapshot({ settings: { profiles } });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        ...createParams().options,
        resume: undefined,
        profileId: 'focused',
        spawnActionContext: ADMITTED_PRESET,
        backendTarget: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
      },
    });

    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    });
    expect(hoisted.acquireAuthoritativePluginRuntimeRegistryLease).not.toHaveBeenCalled();
    expect(hoisted.ensureSessionDirectory).not.toHaveBeenCalled();
    expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
  });

  it.each([[false, 'person'], [true, 'person'], [false, 'Crew row'], [true, 'Crew row']] as const)('uses static support for a native V2 profile with Saved Secret binding=%s chosen by a %s and releases after spawn commit', async (withSecret, chosenBy) => {
    const events: string[] = [];
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
      sessionAttachPayload: null,
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({ ok: true, directoryCreated: false });
    await setAccountSnapshot({
      secretBindingsByProfileId: withSecret ? { focused: { PROFILE_SECRET: 'happier:shared-secret:v1:spawn-fixture' } } : {},
      settings: {
        profiles: [{
          v: 2, id: 'focused', name: 'Focused',
          extraEnvironmentVariables: [{ name: 'TEAM_FLAG', value: '1' }, ...(withSecret ? [{ name: 'PROFILE_SECRET', value: '' }] : [])],
          envVarRequirements: withSecret ? [{ name: 'PROFILE_SECRET', kind: 'secret', required: true }] : [],
          defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
          createdAt: 1, updatedAt: 1,
        }],
      },
    });
    if (withSecret) {
      // OS credential-store boundary supplies the same synthetic Account as admission.
      const persistence = await import('@/persistence');
      vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(createParams().credentials);
      await serveSpawnFixtureSecret();
    }
    const release = vi.fn(async () => { events.push('release'); });
    const contributes = createRegistryWithBackendOwners({ codex: 'happier.agent.codex' });
    const codexContribution = contributes.agentDefinitionsById.get('codex')!;
    contributes.agentDefinitionsById.set('codex', {
      ...codexContribution,
      definition: {
        ...codexContribution.definition,
        providerRequirements: {
          acceptsProtocols: ['openai-responses'],
          required: { streaming: true, toolRoundTrips: true },
          credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
          authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: ['THIRD_PARTY_AUTH'] },
          materialization: 'engineConfig', applyPolicy: 'restart_session', supportsFreeformModelIds: true,
        },
      },
    } as never);
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry: createAdmittedRuntimeRegistry({ codex: 'happier.agent.codex' }, contributes),
      source: 'active',
      release,
    });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true, cleanupOnFailure: null, cleanupOnExit: null,
      expandedEnvironmentVariables: {}, extraEnvForChild: {},
    });
    let runnerTranscriptSecretValues: readonly string[] | undefined;
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(async (input) => {
      runnerTranscriptSecretValues = takeSessionLaunchSecretValues({ ...input.extraEnvForChildWithMessage });
      events.push('spawn');
      return { type: 'success', sessionId: 'session-1' };
    });

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: { ...createParams().options, resume: '', ...(chosenBy === 'person' ? { profileId: 'focused' } : {}), spawnActionContext: withSecret || chosenBy === 'Crew row' ? { admittedPresetSecretBindingsV1: {
        ...(chosenBy === 'Crew row' ? { presetId: 'focused' } : {}),
        requirements: withSecret ? [{ name: 'PROFILE_SECRET', required: true }] : [],
        bindings: withSecret ? { PROFILE_SECRET: { ref: 'happier:shared-secret:v1:spawn-fixture' } } : {} } } : ADMITTED_PRESET, environmentVariables: chosenBy === 'person' ? { TEAM_FLAG: '1' } : {} },
    });
    expect({ type: result.type, errorCode: result.type === 'error' ? result.errorCode : undefined })
      .toEqual({ type: 'success', errorCode: undefined });
    expect(events).toEqual(['spawn', 'release']);
    if (withSecret) {
      const childInput = vi.mocked(resolveSpawnChildEnvironment).mock.calls.at(-1)?.[0];
      expect(childInput?.profileEnvironmentVariables.PROFILE_SECRET === 'synthetic-spawn-material').toBe(true);
    }
    expect(vi.mocked(resolveSpawnChildEnvironment).mock.calls.at(-1)?.[0].profileEnvironmentVariables).toMatchObject({ TEAM_FLAG: '1' });
    // The runner writes this Session's transcript: the daemon hands it the saved-secret value it injected.
    expect(runnerTranscriptSecretValues?.includes('synthetic-spawn-material') ?? false).toBe(withSecret);
    expect(release).toHaveBeenCalledTimes(1);
    expect(hoisted.createRuntimeProviderSpawnAuthorizationAttempt).not.toHaveBeenCalled();
  });

  it('hands native Connected Account launch credentials to the runner bootstrap for transcript redaction', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true, normalizedExistingSessionId: '', effectiveResume: '',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
      sessionAttachPayload: null, catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({ ok: true, directoryCreated: false });
    await setAccountSnapshot({ settings: {} });
    const release = vi.fn(async () => undefined);
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry: createAdmittedRuntimeRegistry({ codex: 'happier.agent.codex' }),
      source: 'active',
      release,
    });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveConnectedServiceAuthForSpawn } = await import('../connectedServices/resolveConnectedServiceAuthForSpawn');
    const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
    // Dummy credentials: one injected into the Agent env, one written into a runtime-home secretEntries file.
    const envCredential = 'dummy-connected-env-api-key';
    const fileCredential = 'dummy-runtime-home-oauth-token';
    vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReturnValue(true);
    vi.mocked(resolveConnectedServiceAuthForSpawn).mockResolvedValueOnce({
      env: { OPENAI_API_KEY: envCredential },
      secretValues: [envCredential, fileCredential],
      cleanupOnFailure: null,
      cleanupOnExit: null,
      connectedServicesBindings: { v: 2, bindingsByServiceId: {} },
      qualifiedPurposeBindingSnapshot: null,
    });
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true, cleanupOnFailure: null, cleanupOnExit: null,
      expandedEnvironmentVariables: {}, extraEnvForChild: {},
    });
    let runnerTranscriptSecretValues: readonly string[] | undefined;
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(async (input) => {
      runnerTranscriptSecretValues = takeSessionLaunchSecretValues({ ...input.extraEnvForChildWithMessage });
      return { type: 'success', sessionId: 'session-1' };
    });

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: { ...createParams().options, resume: '' },
    });
    expect(result.type).toBe('success');
    expect(runnerTranscriptSecretValues).toEqual(expect.arrayContaining([envCredential, fileCredential]));
  });

  it('rejects a stale deterministic legacy overlay after its terminal migration outcome', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true, normalizedExistingSessionId: '', effectiveResume: '',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'claude' },
      sessionAttachPayload: null, catalogAgentId: 'claude',
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({ ok: true, directoryCreated: false });
    await setAccountSnapshot({ settings: {}, providerConnectionsCatalog: {
      status: 'ready', revision: 1, catalog: splitProviderSettingsV1({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        migration: {
          v: 1,
          completedSources: [{ sourceProfileId: 'deepseek', kind: 'connection', connectionId: ProviderConnectionIdSchema.parse('pc_deepseek') }],
          pendingCustomProfileIds: [], pendingConflicts: [], migratedAt: 2,
        },
      }).catalog,
    } });
    const release = vi.fn(async () => undefined);
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry: { contributes: { agentDefinitionsById: new Map([['claude', { definition: { id: 'claude', kindVersion: 1 } }]]) }, agentRuntimesByAgentId: new Map() },
      source: 'active', release,
    });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        ...createParams().options,
        resume: '',
        runtimeDescriptorV1: undefined,
        profileId: 'deepseek',
        spawnActionContext: ADMITTED_PRESET,
        environmentVariables: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic' },
      },
    });
    expect(result).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
      errorDetail: { code: 'profile_launch_unavailable', profileRefusal: { profileId: 'deepseek' } } });
    expect(resolveSpawnChildEnvironment).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(hoisted.acquireAuthoritativePluginRuntimeRegistryLease).not.toHaveBeenCalled();
  });

  it('authorizes provider bindings before connected services, suppresses conflicting auth, and revalidates before commit', async () => {
    const events: string[] = [];
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
      sessionAttachPayload: null,
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({ ok: true, directoryCreated: false });
    await setAccountSnapshot({
      settings: {
        profiles: [{
          v: 2, id: 'focused', name: 'Focused', extraEnvironmentVariables: [{ name: 'TEAM_FLAG', value: '1' }],
          defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
          createdAt: 1, updatedAt: 1,
        }],
      },
    });
    const contributes = createRegistryWithBackendOwners({ codex: 'happier.agent.codex' });
    const codexContribution = contributes.agentDefinitionsById.get('codex')!;
    contributes.agentDefinitionsById.set('codex', {
      ...codexContribution,
      definition: {
        ...codexContribution.definition,
        providerRequirements: {
          acceptsProtocols: ['openai-responses'], required: { streaming: true, toolRoundTrips: true },
          credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
          authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: ['PROVIDER_KEY'] },
          materialization: 'engineConfig', applyPolicy: 'restart_session', supportsFreeformModelIds: true,
        },
      },
      richDefinition: {
        ...codexContribution.richDefinition,
        definition: {
          ...codexContribution.richDefinition.definition,
          connectedAccounts: [{
            purpose: 'generation-b-anthropic-request',
            service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
            materializationKinds: ['httpHeaders'],
          }],
        },
      },
      catalogEntry: {
        connectedAccountRequestAuthUses: [{
          purpose: 'generation-b-anthropic-request',
          materialization: {
            kind: 'httpHeaders',
            origin: 'https://api.anthropic.com',
            headerNames: ['authorization'],
          },
        }],
      },
    } as never);
    const acceptedLease = {
      registry: createAdmittedRuntimeRegistry({ codex: 'happier.agent.codex' }, contributes),
      source: 'active' as const,
      release: vi.fn(async () => undefined),
    };
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce(acceptedLease);
    const cleanupOnFailure = vi.fn();
    const cleanupOnExit = vi.fn();
    const managedPurposeBinding = {
      purpose: {
        consumer: {
          pluginId: 'happier.provider.cliproxyapi',
          localId: 'cliproxyapi',
        },
        purpose: 'openai-upstream',
      },
      target: {
        kind: 'account' as const,
        account: {
          service: {
            pluginId: 'happier.connected-account.openai',
            localId: 'codex',
          },
          accountId: 'work',
        },
      },
    };
    const materializeAfterHooks = vi.fn(async () => {
      events.push('provider-materialize');
      return {
        ok: true as const,
        materialization: {
          providerEnvironmentOverlay: [{ name: 'PROVIDER_KEY', value: 'secret', source: 'provider' as const }],
          launchMaterialization: { v: 1 as const, kind: 'engineConfig' as const, engineConfig: { provider: 'gateway' } },
          additionalRedactionValues: [],
          cleanup: null,
        },
        redactionLease: {
          redact: (value: string) => value.replaceAll('secret', '[REDACTED]'),
          values: () => ['secret'],
          add: () => {},
          snapshotRedactor: () => (value: string) => value.replaceAll('secret', '[REDACTED]'),
          createStreamingSanitizer: () => ({
            push: (value: string | Uint8Array) => String(value).replaceAll('secret', '[REDACTED]'),
            flush: () => '',
          }),
          close: vi.fn(),
        },
      };
    });
    const revalidateBeforeCommit = vi.fn(async () => {
      events.push('provider-commit-check');
      return { ok: true as const };
    });
    const sessionBindingMetadata = {
      v: 1 as const,
      connectionId: ProviderConnectionIdSchema.parse('pc_gateway'),
      contributionKey: 'plugin.gateway/gateway',
      connectionRevision: 2,
      protocol: 'openai-responses' as const,
      materialization: 'engineConfig' as const,
      adapterBindingKey: 'gateway',
      compatibilityFingerprint: 'compatibility-v1',
      bindingSecurityFingerprint: 'security-v1',
      displaySnapshot: {
        providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named' as const,
        connectionDisplayNameMode: 'custom' as const,
      },
    };
    hoisted.createRuntimeProviderSpawnAuthorizationAttempt.mockImplementationOnce(async (input) => {
      expect(input.lease).toBe(acceptedLease);
      events.push('provider-authorize');
      return {
        ok: true,
        attempt: {
          deployment: { kind: 'external' },
          authorization: {
            ticket: { connectionId: ProviderConnectionIdSchema.parse('pc_gateway') },
            binding: { selection: { model: { id: 'model-a', name: 'Model A' } } },
            support: {
              authIsolation: { suppressConnectedServiceIds: ['openai-codex'], ownedEnvKeys: ['PROVIDER_KEY'] },
            },
            sessionBindingMetadata,
          },
          materializeAfterHooks,
          revalidateBeforeCommit,
          cleanupOnFailure,
          takeCleanupOnExit: () => cleanupOnExit,
        },
      };
    });

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { resolveConnectedServiceAuthForSpawn } = await import('../connectedServices/resolveConnectedServiceAuthForSpawn');
    const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReturnValueOnce(true);
    vi.mocked(resolveConnectedServiceAuthForSpawn).mockImplementationOnce(async (input) => {
      events.push('connected-services');
      expect(input.connectedServicesBindingsRaw).toEqual(ConnectedServiceBindingsV2IngressSchema.parse({
        v: 1,
        bindingsByServiceId: {
          github: { source: 'connected', selection: 'profile', profileId: 'github-work' },
          anthropic: { source: 'connected', selection: 'profile', profileId: 'anthropic-work' },
        },
      }));
      expect(input.resolveQualifiedPurposeBindingSnapshot?.(
        ConnectedServiceBindingsV2IngressSchema.parse(input.connectedServicesBindingsRaw),
      )?.bindings).toEqual([{
        purpose: {
          consumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
          purpose: 'generation-b-anthropic-request',
        },
        target: {
          kind: 'account',
          account: {
            service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
            accountId: 'anthropic-work',
          },
        },
      }]);
      return null;
    });
    vi.mocked(resolveSpawnChildEnvironment).mockImplementation(async (input) => {
      expect((input as { pluginRuntimeRegistry?: unknown }).pluginRuntimeRegistry).toBe(
        acceptedLease.registry,
      );
      if (input.providerBindingPrerequisitesOnly) {
        expect(input.providerBindingContext?.agentTargetKey).toBe('agent:happier.agent.codex/codex');
        events.push('provider-preflight');
        return {
          ok: true,
          cleanupOnFailure: null,
          cleanupOnExit: null,
          expandedEnvironmentVariables: {},
          extraEnvForChild: {} as Record<string, string>,
        };
      }
      expect(input.providerBindingContext?.agentTargetKey).toBe('agent:happier.agent.codex/codex');
      events.push('generic-hooks');
      const late = await input.materializeProviderBindingAfterHooks?.(undefined);
      if (!late) throw new Error('Expected late provider materialization');
      if (!late.ok) throw new Error(late.errorMessage);
      return {
        ok: true,
        cleanupOnFailure: null,
        cleanupOnExit: null,
        expandedEnvironmentVariables: {},
        extraEnvForChild: { PROVIDER_KEY: 'secret' } as Record<string, string>,
        providerEnvKeys: ['PROVIDER_KEY'],
        providerBindingLaunchHandoff: late.providerBindingLaunchHandoff,
      };
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(async (input) => {
      const commitRefusal = await input.revalidateBeforeCommit?.() ?? null;
      expect(commitRefusal).toBeNull();
      events.push('child-commit');
      expect(input.sanitizeDiagnosticText?.('child echoed secret')).toBe('child echoed [REDACTED]');
      // The runner masks the Provider's key in what the Agent writes.
      expect(takeSessionLaunchSecretValues({ ...input.extraEnvForChildWithMessage })).toEqual(['secret']);
      expect(input.trackedSpawnOptions).toMatchObject({ providerBindingMetadataV1: sessionBindingMetadata });
      const handoff = consumeProviderBindingLaunchHandoffFromEnvironments([{ ...input.extraEnvForChildWithMessage }]);
      expect(handoff).toMatchObject({ sessionBindingMetadata });
      return { type: 'success', sessionId: 'session-1' };
    });

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      resolveProvidersFeatureEnabled: async () => true,
      activateSessionPurposeBindings: createSpawnPurposeBindingOwner().activateSessionPurposeBindings,
      options: {
        ...createParams().options,
        resume: undefined,
        profileId: 'focused',
        spawnActionContext: ADMITTED_PRESET,
        environmentVariables: { TEAM_FLAG: '1' },
        machineId: 'machine-a',
        modelSelection: {
          v: 1,
          updatedAt: 1,
          ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'),
            modelId: 'model-a',
          },
        },
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': { source: 'connected', selection: 'profile', profileId: 'codex-work' },
            github: { source: 'connected', selection: 'profile', profileId: 'github-work' },
            anthropic: { source: 'connected', selection: 'profile', profileId: 'anthropic-work' },
          },
        },
      },
    });

    expect(result).toEqual({ type: 'success', sessionId: 'session-1' });
    expect(events).toEqual([
      'provider-authorize',
      'provider-preflight',
      'connected-services',
      'generic-hooks',
      'provider-materialize',
      'provider-commit-check',
      'child-commit',
    ]);
    expect(materializeAfterHooks).toHaveBeenCalledTimes(1);
    expect(revalidateBeforeCommit).toHaveBeenCalledTimes(1);
    // One for the start, one for telling plugins about the new Session afterwards.
    expect(hoisted.acquireAuthoritativePluginRuntimeRegistryLease).toHaveBeenCalledTimes(2);
  });

  it('defers managed Provider sessionDemand to a current runner bootstrap without daemon allocation', async () => {
    const events: string[] = [];
    const connectionId = ProviderConnectionIdSchema.parse('pc_managed_gateway');
    await setAccountSnapshot({ settings: {} });
    const projectionTransport = await import('@/session/transport/rpc/machineRpc');
    const projectionResponse = { status: 'success' as const, agentTargetKey: 'agent:happier.agent.codex/codex', groups: [] };
    const projectProviderModelsForAccount = vi.fn(async () => projectionResponse);
    const machineRpc = vi.spyOn(projectionTransport, 'callExactMachineRpc').mockResolvedValue(projectionResponse);
    const providerIdentity = {
      pluginId: 'happier.provider.cliproxyapi',
      localId: 'cliproxyapi',
    } as const;
    const runtimeBindingBasis = createManagedProviderRuntimeBindingBasis({
      connectionId,
      pluginId: providerIdentity.pluginId,
      providerLocalId: providerIdentity.localId,
    });
    const managedPurposeBinding = {
      purpose: {
        consumer: {
          pluginId: 'happier.provider.cliproxyapi',
          localId: 'cliproxyapi',
        },
        purpose: 'openai-upstream',
      },
      target: {
        kind: 'account' as const,
        account: {
          service: {
            pluginId: 'happier.connected-account.openai',
            localId: 'codex',
          },
          accountId: 'managed-work',
        },
      },
    };
    const sessionBindingMetadata = {
      v: 1 as const,
      connectionId,
      contributionKey: 'happier.provider.cliproxyapi/cliproxyapi',
      connectionRevision: 1,
      protocol: 'openai-responses' as const,
      materialization: 'engineConfig' as const,
      adapterBindingKey: 'cliproxyapi',
      compatibilityFingerprint: 'compatibility-v1',
      bindingSecurityFingerprint: 'managed-binding-security-v1',
      runtimeBindingBasis,
      displaySnapshot: {
        providerName: 'CLIProxyAPI',
        connectionName: 'CLIProxyAPI managed',
        connectionRole: 'default' as const,
        connectionDisplayNameMode: 'automatic' as const,
      },
    };
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: 'managed-session-1',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({
      ok: true,
      directoryCreated: false,
    });
    const acceptedLease = {
      registry: {
        ...createAdmittedRuntimeRegistry({ codex: 'happier.agent.codex' }),
        contributes: {
          agentDefinitionsById: new Map([['codex', {
            id: 'codex',
            identity: {
              pluginId: 'happier.agent.codex',
              localId: 'codex',
            },
            pluginId: 'happier.agent.codex',
            provenance: 'first_party' as const,
            source: { kind: 'bundled' as const },
            definition: {
              id: 'codex',
              kindVersion: 1,
              providerRequirements: {
                acceptsProtocols: ['openai-responses'],
                required: { streaming: true, toolRoundTrips: true },
                credentialSupport: { supportsNoAuth: false, apiKeyTransports: [] },
                authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] },
                materialization: 'engineConfig',
                applyPolicy: 'restart_session',
                supportsFreeformModelIds: true,
              },
            },
            richDefinition: {
              provenance: 'first_party' as const,
              definition: {
                id: 'codex',
                title: { key: 'agents.codex.title', fallback: 'Codex' },
                description: {
                  key: 'agents.codex.description',
                  fallback: 'Codex',
                },
                runtime: { kind: 'custom' as const },
                primary: 'sessions' as const,
                capabilities: {
                  sessions: {
                    open: ['create' as const],
                    delivery: ['newTurn' as const],
                    cancel: true,
                  },
                },
              },
            },
          }]]),
        },
        agentRuntimesByAgentId: new Map([['codex', {
          ...createAdmittedRuntimeRegistry({ codex: 'happier.agent.codex' }).agentRuntimesByAgentId.get('codex'),
          pluginId: 'happier.agent.codex',
          pluginVersion: '1.0.0',
          agentId: 'codex',
          occurrenceId: 'codex-managed-occurrence',
          sourceCustody: {
            kind: 'managed',
            immutableGenerationId: 'agent-immutable-q',
            installSource: 'localPath',
          },
          hasPrimaryRuntime: true,
          retirementSignal: new AbortController().signal,
        }]]),
        runtimeCapabilitiesByPluginId: new Map([[
          'happier.agent.codex',
          new Set(['agents', 'sessionHooks']),
        ]]),
        activateContributionsOnDemand: async () => [],
      },
      source: 'active' as const,
      release: vi.fn(async () => undefined),
    };
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce(acceptedLease);
    let cleanupTransferred = false;
    const cleanupOnFailureEffect = vi.fn();
    const cleanupOnFailure = vi.fn(() => {
      if (!cleanupTransferred) cleanupOnFailureEffect();
    });
    const cleanupOnExit = vi.fn();
    const revalidateBeforeCommit = vi.fn(async () => {
      events.push('provider-commit-check');
      return { ok: true as const };
    });
    const managedAttempt = {
      deployment: { kind: 'managedLocal' as const },
      authorization: {
        deployment: {
          kind: 'managedLocal' as const,
          contribution: {
            identity: {
              pluginId: 'happier.provider.cliproxyapi',
              localId: 'cliproxyapi',
            },
            definition: {
              name: 'CLIProxyAPI',
              managedRuntime: {
                kind: 'managed' as const,
                endpointTemplateIds: ['responses'],
              },
            },
          },
          implementation: {
            implementationIdentity:
              managedPurposeBinding.purpose.consumer,
            managedRuntime: {
              kind: 'managed' as const,
              dependencies: [],
              endpointTemplateIds: ['responses'],
              connectedAccounts: [],
              requestAuthUses: [{
                purpose:
                  managedPurposeBinding.purpose.purpose,
                materialization: {
                  kind: 'httpHeaders' as const,
                  origin: 'https://chatgpt.com',
                  headerNames: [
                    'authorization',
                    'chatgpt-account-id',
                  ],
                },
              }],
            },
            facet: {
              requestAuthUses: [{
                purpose:
                  managedPurposeBinding.purpose.purpose,
                materialization: {
                  kind: 'httpHeaders' as const,
                  origin: 'https://chatgpt.com',
                  headerNames: [
                    'authorization',
                    'chatgpt-account-id',
                  ],
                },
              }],
            },
            purposeBindings: {
              v: 1 as const,
              bindings: [managedPurposeBinding],
            },
          },
        },
        ticket: {
          connectionId,
          connectionRevision: 1,
          machineId: 'machine-a',
        },
        binding: {
          selection: { model: { id: 'model-a' } },
          endpoint: {
            endpointTemplateId: 'responses',
            protocol: 'openai-responses' as const,
            publicHeaders: {},
          },
        },
        support: {
          authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] },
        },
        sessionBindingMetadata,
      },
      isAuthorizationCurrent: () => true,
      isRetainedAuthorizationCurrent: () => true,
      revalidateBeforeEffect: vi.fn(async () => ({ ok: true as const })),
      revalidateBeforeCommit,
      materializeManagedEndpoint: vi.fn(),
      cleanupOnFailure,
      takeCleanupOnExit: () => {
        cleanupTransferred = true;
        return cleanupOnExit;
      },
    };
    hoisted.createRuntimeProviderSpawnAuthorizationAttempt.mockImplementationOnce(async (input) => {
      events.push('provider-authorize');
      await input.readModelProjection?.({ machineId: 'machine-a', agentTargetKey: projectionResponse.agentTargetKey,
        mode: 'management', sourceCatalog: true,
        providerConnection: { connectionId, expectedConnectionSecurityFingerprint: 'connection-security' } }, new AbortController().signal);
      return { ok: true, attempt: managedAttempt };
    });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { resolveConnectedServiceAuthForSpawn } = await import('../connectedServices/resolveConnectedServiceAuthForSpawn');
    const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { createSessionAttachFile } = await import('../sessionAttachFile');
    vi.mocked(createSessionAttachFile).mockResolvedValueOnce({
      filePath: '/tmp/managed-session-1-attach.json',
      cleanup: vi.fn(async () => undefined),
    });
    vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReturnValueOnce(true);
    vi.mocked(resolveConnectedServiceAuthForSpawn).mockImplementationOnce(async () => {
      events.push('connected-services');
      return null;
    });
    vi.mocked(resolveSpawnChildEnvironment).mockImplementationOnce(async (input) => {
      events.push('generic-hooks');
      expect(input.providerBindingContext).toEqual({
        v: 1,
        agentTargetKey: 'agent:happier.agent.codex/codex',
        connectionId,
        modelId: 'model-a',
      });
      expect(input.materializeProviderBindingAfterHooks).toBeUndefined();
      return {
        ok: true,
        cleanupOnFailure: null,
        cleanupOnExit: null,
        expandedEnvironmentVariables: {},
        extraEnvForChild: {},
        agentCliLaunchSpec: {
          source: 'override',
          resolvedPath: '/workspace/.profile/bin/codex',
          command: '/workspace/.profile/bin/codex',
          args: [],
        },
      };
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(async (input) => {
      expect(input.runnerAgentSessionBootstrapAuthorization).toMatchObject({
        descriptor: {
          pluginId: 'happier.agent.codex',
          agentId: 'codex',
          backendId: 'codex',
          occurrenceId: 'codex-managed-occurrence',
          sourceCustody: { kind: 'managed', immutableGenerationId: 'agent-immutable-q', installSource: 'localPath' },
        },
        bootstrapFilePath: expect.any(String),
        authorityFilePath: expect.any(String),
      });
      expect(await input.revalidateBeforeCommit?.()).toBeNull();
      expect(input.runnerAgentInvocationContext).toMatchObject({
        cwd: '/tmp/project',
        environment: {},
        agentCliLaunch: {
          localAgentId: 'codex',
          spec: {
            source: 'override',
            resolvedPath: '/workspace/.profile/bin/codex',
            command: '/workspace/.profile/bin/codex',
            args: [],
          },
        },
      });
      events.push('child-commit');
      return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
        errorMessage: 'fixture launch refusal after runner handoff',
      };
    });

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      machineId: 'machine-a',
      projectProviderModelsForAccount,
      organizationPolicy: { status: 'absent' },
      resolveManagedPurposeBindingIntent: async ({ purpose, target }) => ({ purpose, target }),
      connectedAccountRequestAuthHttpPort: 18_765,
      resolveProvidersFeatureEnabled: async () => true,
      activateSessionPurposeBindings: vi.fn((input: Parameters<ReturnType<typeof createSpawnPurposeBindingOwner>['activateSessionPurposeBindings']>[0]) => {
        events.push('lease');
        return createSpawnPurposeBindingOwner().activateSessionPurposeBindings(input);
      }),
      options: {
        ...createParams().options,
        existingSessionId: 'managed-session-1',
        resume: undefined,
        machineId: 'machine-a',
        connectedServiceMaterializationIdentityV1: {
          v: 1,
          id: 'csm_managed_session_1',
          createdAt: 1,
          source: 'first_spawn',
        },
        modelSelection: {
          v: 1,
          updatedAt: 1,
          ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: connectionId,
            modelId: 'model-a',
          },
        },
      },
    });

    expect(result).toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
      errorMessage: 'fixture launch refusal after runner handoff',
    });
    expect(machineRpc).not.toHaveBeenCalled();
    expect(projectProviderModelsForAccount).toHaveBeenCalledTimes(1);
    machineRpc.mockRestore();
    expect(events).toEqual([
      'provider-authorize',
      'connected-services',
      'lease',
      'generic-hooks',
      'provider-commit-check',
      'child-commit',
    ]);
    expect(managedAttempt.revalidateBeforeEffect).not.toHaveBeenCalled();
    expect(managedAttempt.materializeManagedEndpoint).not.toHaveBeenCalled();
    expect(cleanupOnFailure).toHaveBeenCalledOnce();
    expect(cleanupOnFailureEffect).not.toHaveBeenCalled();
    expect(cleanupOnExit).toHaveBeenCalledOnce();
  });

  it.each(['removed', 'left behind'] as const)('preserves the final Provider refusal when the pending session-attach file is %s', async (cleanup) => {
    const setup = await configureProviderBoundExistingSessionSpawn();
    if (cleanup === 'left behind') {
      setup.attachCleanup.mockRejectedValueOnce(new Error('session attach removal failed'));
    }
    const error = createProviderErrorV1('provider_authorization_changed', {
      connectionId: setup.connectionId,
      machineId: 'machine-a',
    });
    setup.revalidateBeforeCommit.mockResolvedValueOnce({
      ok: false,
      error,
    });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(async (input) => {
      const refusal = await input.revalidateBeforeCommit?.() ?? null;
      if (!refusal) throw new Error('Expected final Provider commit refusal');
      return refusal;
    });

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      resolveProvidersFeatureEnabled: async () => true,
      options: {
        ...createParams().options,
        resume: undefined,
        existingSessionId: 'existing-session-1',
        machineId: 'machine-a',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        modelSelection: {
          v: 1,
          updatedAt: 1,
          ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: setup.connectionId,
            modelId: 'model-a',
          },
        },
        providerBindingMetadataV1: setup.sessionBindingMetadata,
      },
    });

    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'provider_authorization_changed',
      errorDetail: { providerError: error },
    });
    expect(setup.attachCleanup).toHaveBeenCalledTimes(1);
    expect(setup.providerCleanupOnFailure).toHaveBeenCalledTimes(1);
    expect(setup.providerCleanupOnExit).not.toHaveBeenCalled();
    expect(setup.releaseRuntimeRegistryLease).toHaveBeenCalledTimes(1);
    if (cleanup === 'left behind') {
      const { logger } = await import('@/ui/logger');
      expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { error: 'session attach removal failed' });
    }
  });

  it('keeps the account a Provider replaces with the Session, for the day the person leaves the Provider', async () => {
    const setup = await configureProviderBoundExistingSessionSpawn({ suppressConnectedServiceIds: ['openai'] });
    const connectedServices = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
      'happier.voice.openai/openai': { source: 'connected', selection: 'profile', profileId: 'work' } } });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const kept: unknown[] = [];
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(async input => {
      kept.push(input.trackedSpawnOptions.connectedServices);
      return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: 'the fixture starts nothing' };
    });
    await executeSpawnSessionRequest({ ...createParams(), resolveProvidersFeatureEnabled: async () => true, options: {
      ...createParams().options, resume: undefined, existingSessionId: 'existing-session-1', machineId: 'machine-a', connectedServices,
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: setup.connectionId, modelId: 'model-a' } },
      providerBindingMetadataV1: setup.sessionBindingMetadata,
    } });
    expect(kept).toEqual([connectedServices]);
  });

  it('retains launch resources when tmux cannot reconcile an untracked possibly-live child', async () => {
    const setup = await configureProviderBoundExistingSessionSpawn();
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(async (input) => {
      const commitRefusal = await input.revalidateBeforeCommit?.() ?? null;
      expect(commitRefusal).toBeNull();
      const lifecycleInput = input as typeof input & { onUntrackedHostedChild?: () => void };
      lifecycleInput.onUntrackedHostedChild?.();
      return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
        errorMessage: 'tmux client outcome could not be reconciled',
      };
    });

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      resolveProvidersFeatureEnabled: async () => true,
      options: {
        ...createParams().options,
        resume: undefined,
        existingSessionId: 'existing-session-1',
        machineId: 'machine-a',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        modelSelection: {
          v: 1,
          updatedAt: 1,
          ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: setup.connectionId,
            modelId: 'model-a',
          },
        },
        providerBindingMetadataV1: setup.sessionBindingMetadata,
      },
    });

    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
    });
    expect(setup.attachCleanup).not.toHaveBeenCalled();
    expect(setup.providerCleanupOnFailure).not.toHaveBeenCalled();
    expect(setup.providerCleanupOnExit).not.toHaveBeenCalled();
    expect(setup.releaseRuntimeRegistryLease).not.toHaveBeenCalled();
  });

  it('sanitizes a post-attach downstream throw and cleans the attach and Provider resources exactly once', async () => {
    const setup = await configureProviderBoundExistingSessionSpawn();
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockRejectedValueOnce(
      new Error('downstream failure echoed secret'),
    );

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      organizationPolicy: { status: 'absent' },
      resolveProvidersFeatureEnabled: async () => true,
      options: {
        ...createParams().options,
        resume: undefined,
        existingSessionId: 'existing-session-1',
        machineId: 'machine-a',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        modelSelection: {
          v: 1,
          updatedAt: 1,
          ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: setup.connectionId,
            modelId: 'model-a',
          },
        },
        providerBindingMetadataV1: setup.sessionBindingMetadata,
      },
    });

    expect(result).toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
      errorMessage: 'Failed to spawn session: downstream failure echoed [REDACTED]',
      errorDetail: { kind: 'launch_error', code: 'SPAWN_FAILED', message: 'downstream failure echoed [REDACTED]',
        failureCause: { phase: 'client_start', failureReason: 'unknown', actionCause: {
          phase: 'session.launch.runner_launch', errorClass: 'Error', errorCode: null, httpStatus: null } } },
    });
    expect(setup.attachCleanup).toHaveBeenCalledTimes(1);
    expect(setup.providerCleanupOnFailure).toHaveBeenCalledTimes(1);
    expect(setup.providerCleanupOnExit).not.toHaveBeenCalled();
    expect(setup.releaseRuntimeRegistryLease).toHaveBeenCalledTimes(1);

    const { logger } = await import('@/ui/logger');
    expect(logger.debug).toHaveBeenCalledWith(
      '[DAEMON RUN] Session spawn failed after startup preparation',
      { error: 'downstream failure echoed [REDACTED]' },
    );
    expect(JSON.stringify(vi.mocked(logger.debug).mock.calls))
      .not.toContain('downstream failure echoed secret');
  });

  it('returns one typed incomplete-retirement result when precommit Provider cleanup fails', async () => {
    const setup = await configureProviderBoundExistingSessionSpawn({
      providerCleanupFailure: new Error('managed_provider_stop_unavailable'),
    });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockRejectedValueOnce(
      new Error('marker publication failed'),
    );

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      organizationPolicy: { status: 'absent' },
      resolveProvidersFeatureEnabled: async () => true,
      options: {
        ...createParams().options,
        resume: undefined,
        existingSessionId: 'existing-session-1',
        machineId: 'machine-a',
        backendTarget: {
          kind: 'backend',
          backendId: 'codex',
          sourceKind: 'built_in',
        },
        modelSelection: {
          v: 1,
          updatedAt: 1,
          ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: setup.connectionId,
            modelId: 'model-a',
          },
        },
        providerBindingMetadataV1: setup.sessionBindingMetadata,
      },
    });

    expect(result).toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
      errorMessage:
        'startup_retirement_incomplete:exit_cleanup_incomplete',
      errorDetail: { kind: 'launch_error', code: 'STARTUP_RETIREMENT_INCOMPLETE', message: 'startup_retirement_incomplete:exit_cleanup_incomplete' },
    });
    expect(setup.providerCleanupOnFailure).toHaveBeenCalledTimes(1);
    expect(setup.providerCleanupOnExit).not.toHaveBeenCalled();
    expect(setup.releaseRuntimeRegistryLease).toHaveBeenCalledTimes(1);
  });

  it('fails provider-bound spawn closed at the root feature gate before provider preflight or authorization', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
      sessionAttachPayload: null,
      catalogAgentId: 'codex',
    });
    await setAccountSnapshot({
      settings: { profiles: [{
        v: 2, id: 'focused', name: 'Focused', extraEnvironmentVariables: [{ name: 'TEAM_FLAG', value: '1' }],
        defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
        createdAt: 1, updatedAt: 1,
      }] },
    });
    const release = vi.fn(async () => undefined);
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry: { contributes: { agentDefinitionsById: new Map([['codex', { definition: { id: 'codex', kindVersion: 1 } }]]) }, agentRuntimesByAgentId: new Map() },
      source: 'active', release,
    });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      resolveProvidersFeatureEnabled: async () => false,
      options: {
        ...createParams().options,
        resume: undefined,
        profileId: 'focused',
        spawnActionContext: ADMITTED_PRESET,
        environmentVariables: { TEAM_FLAG: '1' },
        machineId: 'machine-a',
        modelSelection: {
          v: 1,
          updatedAt: 1,
          ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'),
            modelId: 'model-a',
          },
        },
      },
    } as never);

    expect(result).toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'provider_feature_disabled',
      errorDetail: {
        kind: 'provider_error',
        providerError: {
          v: 1,
          code: 'provider_feature_disabled',
          connectionId: 'pc_gateway',
          machineId: 'machine-a',
          retryable: false,
          action: 'review_features',
        },
      },
    });
    expect(resolveSpawnChildEnvironment).not.toHaveBeenCalled();
    expect(hoisted.createRuntimeProviderSpawnAuthorizationAttempt).not.toHaveBeenCalled();
    // A definitive Provider refusal must not leave a workspace behind: the
    // requested directory is only created once the Provider decision admits
    // the spawn.
    expect(hoisted.ensureSessionDirectory).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('keeps the typed workspace cause and path-free log when launch retirement also fails', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      catalogAgentId: 'codex',
    });
    const { ensureSessionDirectory } = await vi.importActual<typeof import('./ensureSessionDirectory')>('./ensureSessionDirectory');
    hoisted.ensureSessionDirectory.mockImplementationOnce(ensureSessionDirectory);
    const release = vi.fn(async () => { throw new Error('Unable to release registry'); });
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry: createAdmittedRuntimeRegistry({ codex: 'happier.agent.codex' }),
      source: 'active',
      release,
    });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { logger } = await import('@/ui/logger');
    const { withWebLatencyTrace } = await import('../externalActions/webLatencyTrace');
    const requestId = '12345678-1234-4123-8123-123456789abc';

    await withTempDir('happier-workspace-refusal-', async root => {
      const workspace = join(root, 'PRIVATE_WORKSPACE');
      await (await import('node:fs/promises')).writeFile(workspace, '');
      const base = createParams();
      const traceSetting = process.env.HAPPIER_WEB_LATENCY_TRACE;
      vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', '1');
      const result = await withWebLatencyTrace(requestId, () => executeSpawnSessionRequest({
        ...base,
        organizationPolicy: { status: 'absent' },
        options: { ...base.options, directory: workspace, resume: undefined },
      })).finally(() => vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', traceSetting));
      expect(result).toMatchObject({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.DIRECTORY_CREATE_FAILED,
        errorDetail: { failureCause: { phase: 'workspace', code: 'workspace_not_directory' } },
      });
      expect(vi.mocked(logger.infoFile)).toHaveBeenCalledWith(
        '[DAEMON RUN] Workspace preparation refused', { phase: 'workspace', code: 'workspace_not_directory' },
      );
      expect(logger.infoFile).toHaveBeenCalledWith('[DAEMON RUN] Spawn preparation phase', expect.objectContaining({
        requestId, phase: 'provider_authorization', durationMs: expect.any(Number),
      }));
      expect(JSON.stringify([result, vi.mocked(logger.infoFile).mock.calls])).not.toContain('PRIVATE_WORKSPACE');
    });
    expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('releases a profile-validation lease when a provider-bound request lacks a machine id', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true, normalizedExistingSessionId: '', effectiveResume: '',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
      sessionAttachPayload: null, catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({ ok: true, directoryCreated: false });
    await setAccountSnapshot({ settings: { profiles: [{
      v: 2, id: 'focused', name: 'Focused', extraEnvironmentVariables: [{ name: 'TEAM_FLAG', value: '1' }],
      defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {}, createdAt: 1, updatedAt: 1,
    }] } });
    const release = vi.fn(async () => undefined);
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry: { contributes: { agentDefinitionsById: new Map([['codex', { definition: { id: 'codex', kindVersion: 1 } }]]) }, agentRuntimesByAgentId: new Map() },
      source: 'active', release,
    });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const result = await executeSpawnSessionRequest({
      ...createParams(), resolveProvidersFeatureEnabled: async () => true,
      options: {
        ...createParams().options, resume: undefined, profileId: 'focused', spawnActionContext: ADMITTED_PRESET, environmentVariables: { TEAM_FLAG: '1' },
        modelSelection: {
          v: 1, updatedAt: 1,
          ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'), modelId: 'model-a' },
        },
      },
    } as never);
    expect(result).toMatchObject({ type: 'error', errorMessage: 'provider_incompatible_with_agent' });
    expect(release).toHaveBeenCalledTimes(1);
    expect(hoisted.createRuntimeProviderSpawnAuthorizationAttempt).not.toHaveBeenCalled();
  });

  it('registers the established workspace once without turning plugin trust or failure into a session result', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValue({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      catalogAgentId: 'codex',
    });
    hoisted.refreshAccountSettingsForMinimumVersion.mockResolvedValue(null);
    hoisted.ensureSessionDirectory.mockImplementation(
      async () => ({ ok: true, directoryCreated: false }),
    );
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { createSessionAttachFile } = await import('../sessionAttachFile');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValue({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValue({
      type: 'success',
      sessionId: 'session-1',
    });
    const controlPluginDevelopment = vi.fn()
      .mockResolvedValueOnce({
        kind: 'trustRequired' as const,
        projectRoot: '/tmp/project',
        pluginRoot: '/tmp/project/.happier/plugins',
        status: { roots: [], plugins: [] },
      })
      .mockResolvedValueOnce({
        kind: 'failed' as const,
        code: 'plugin_development_root_invalid',
        message: 'Workspace plugin discovery failed',
        status: { roots: [], plugins: [] },
      });
    const params = {
      ...createParams(),
      options: {
        ...createParams().options,
        resume: undefined,
        accountSettingsVersionHint: 42,
      },
      controlPluginDevelopment,
    };
    const trustRequiredResult = await executeSpawnSessionRequest(params);

    expect(trustRequiredResult).toEqual({
      type: 'success',
      sessionId: 'session-1',
    });
    expect(hoisted.ensureSessionDirectory).toHaveBeenCalled();
    expect(controlPluginDevelopment).toHaveBeenCalledOnce();
    expect(controlPluginDevelopment).toHaveBeenCalledWith({
      kind: 'registerWorkspace',
      projectRoot: '/tmp/project',
    });

    const failedResult = await executeSpawnSessionRequest(params);
    expect(failedResult).toEqual({
      type: 'success',
      sessionId: 'session-1',
    });
    expect(controlPluginDevelopment).toHaveBeenCalledTimes(2);
    expect(controlPluginDevelopment).toHaveBeenNthCalledWith(2, {
      kind: 'registerWorkspace',
      projectRoot: '/tmp/project',
    });
    expect(hoisted.refreshAccountSettingsForMinimumVersion).toHaveBeenCalledWith(expect.objectContaining({
      minSettingsVersion: 42,
    }));
    expect(routeSpawnModeAndWaitForWebhook).toHaveBeenCalledWith(expect.not.objectContaining({
      accountSettingsVersionHint: expect.any(Number),
    }));
    expect(resolveSpawnChildEnvironment).toHaveBeenCalledWith(expect.objectContaining({
      happyHomeDir: '/tmp/happier-home',
    }));
  });

  it('starts a Session while the workspace plugin registration is still pending', async () => {
    const { input, routeSpawnModeAndWaitForWebhook } = await prepareAdmittedAgentStart('devin', 'pending-plugins-session');
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    let releaseRegistration: () => void = () => {};
    const registration = new Promise<void>((resolve) => { releaseRegistration = resolve; });
    const controlPluginDevelopment = vi.fn(async () => {
      await registration;
      throw new Error('Optional registration unavailable');
    });
    const backendTargets = await import('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    const actualBackendTargets = await vi.importActual<typeof backendTargets>('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    const started = vi.mocked(backendTargets.resolveConcreteBackendTargetRefV2).withImplementation(
      actualBackendTargets.resolveConcreteBackendTargetRefV2,
      async () => { await executeSpawnSessionRequest({ ...input, controlPluginDevelopment, options: { ...input.options,
        runtimeDescriptorV1: { v: 1, agentId: 'devin', agent: { source: 'cloud', organizationId: 'org-fixture', repo: 'fixture/repo' } } } }); });
    try {
      await vi.waitFor(() => expect(controlPluginDevelopment).toHaveBeenCalled(), { timeout: 20_000 });
      await vi.waitFor(() => expect(routeSpawnModeAndWaitForWebhook).toHaveBeenCalled(), { timeout: 5_000 });
    } finally {
      releaseRegistration();
      await started;
    }
  });

  it('injects daemon-owned server selection into spawned session child env', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'claude',
      },
      sessionAttachPayload: null,
      catalogAgentId: 'claude',
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockClear();
    vi.mocked(resolveSpawnChildEnvironment).mockClear();
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {
        HAPPIER_HOME_DIR: '/tmp/stale-home',
        HAPPIER_ACTIVE_SERVER_ID: 'stale-server',
        HAPPIER_SERVER_URL: 'http://stale-public.example.test',
        HAPPIER_LOCAL_SERVER_URL: 'http://127.0.0.1:52753',
        HAPPIER_PUBLIC_SERVER_URL: 'http://stale-public.example.test',
        HAPPIER_WEBAPP_URL: 'http://stale-web.example.test',
      },
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'session-1',
    });

    await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        ...createParams().options,
        resume: undefined,
        runtimeDescriptorV1: undefined,
      },
      processEnv: {},
    });

    expect(routeSpawnModeAndWaitForWebhook).toHaveBeenCalledWith(expect.objectContaining({
      extraEnvForChildWithMessage: expect.objectContaining({
        HAPPIER_HOME_DIR: '/tmp/happier-home',
        HAPPIER_ACTIVE_SERVER_ID: 'dev-local',
        HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID:
          process.env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID ?? 'dev-local',
        HAPPIER_SERVER_URL: 'http://dev-public.example.test',
        HAPPIER_LOCAL_SERVER_URL: 'http://127.0.0.1:53288',
        HAPPIER_PUBLIC_SERVER_URL: 'http://dev-public.example.test',
        HAPPIER_WEBAPP_URL: 'http://dev-web.example.test',
      }),
    }));
  });

  it.each([
    {
      name: 'OhMyPi no-models spawn gate',
      requestBackendTarget: undefined,
      effectiveBackendTargetV2: {
        kind: 'backend',
        backendId: 'ohMyPi',
        sourceKind: 'built_in',
      },
      catalogAgentId: 'ohMyPi',
    },
    {
      name: 'Antigravity localharness spawn gate',
      requestBackendTarget: {
        kind: 'backend',
        backendId: 'antigravity',
        sourceKind: 'built_in',
      },
      effectiveBackendTargetV2: {
        kind: 'backend',
        backendId: 'antigravity-localharness',
        configuredBackendId: 'antigravity-localharness',
        sourceKind: 'configured',
      },
      catalogAgentId: null,
    },
    {
      name: 'Codex allowed control',
      requestBackendTarget: {
        kind: 'backend',
        backendId: 'codex',
        sourceKind: 'built_in',
      },
      effectiveBackendTargetV2: {
        kind: 'backend',
        backendId: 'codex',
        sourceKind: 'built_in',
      },
      catalogAgentId: 'codex',
    },
  ] as const)('uses the effective concrete backend target for $name child spawn ingress', async ({
    requestBackendTarget,
    effectiveBackendTargetV2,
    catalogAgentId,
  }) => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2,
      sessionAttachPayload: null,
      catalogAgentId,
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockClear();
    vi.mocked(resolveSpawnChildEnvironment).mockClear();
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'session-1',
    });

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        directory: '/tmp/project',
        connectedServices: { v: 2, bindingsByServiceId: {} },
        ...(requestBackendTarget ? { backendTarget: requestBackendTarget } : {}),
      },
      processEnv: {},
    });

    expect(result).toEqual({
      type: 'success',
      sessionId: 'session-1',
    });
    expect(resolveSpawnChildEnvironment).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({
        backendTarget: effectiveBackendTargetV2,
      }),
    }));
    expect(routeSpawnModeAndWaitForWebhook).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({
        backendTarget: effectiveBackendTargetV2,
      }),
      trackedSpawnOptions: expect.objectContaining({
        backendTarget: effectiveBackendTargetV2,
      }),
      effectiveBackendTargetV2,
    }));
  });

  it('does not inject the retired fixed plugin local-services bridge authority into child env', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: null,
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'session-1',
    });

    await executeSpawnSessionRequest({
      ...createParams(),
      processEnv: {},
    });

    const spawnParams = vi.mocked(routeSpawnModeAndWaitForWebhook).mock.calls.at(-1)?.[0] as any;
    expect(spawnParams.extraEnvForChildWithMessage).not.toHaveProperty(
      'HAPPIER_PLUGIN_LOCAL_SERVICES_BRIDGE_TOKEN',
    );
    expect(spawnParams.extraEnvForChildWithMessage).not.toHaveProperty(
      'HAPPIER_PLUGIN_LOCAL_SERVICES_BRIDGE_TOKEN_FILE',
    );
    expect(spawnParams).not.toHaveProperty('localServicesBridgeAuthorization');
  });

  it('acquires the authoritative runtime lease for the built-in Agent runner bootstrap', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    const effectiveBackendTargetV2 = {
      kind: 'backend',
      sourceKind: 'built_in',
      backendId: 'opencode',
    } as const;
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2,
      sessionAttachPayload: null,
      catalogAgentId: 'opencode',
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry: createAdmittedRuntimeRegistry({
        opencode: 'happier.agent.opencode',
      }),
      source: 'active',
      release: vi.fn(async () => undefined),
    });
    const { resolveConcreteBackendTargetRefV2 } = await import('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    vi.mocked(resolveConcreteBackendTargetRefV2).mockReturnValueOnce(effectiveBackendTargetV2);
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'session-1',
    });

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        ...createParams().options,
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'opencode',
          agent: {},
        },
      },
      processEnv: {},
    });

    expect(result).toEqual({
      type: 'success',
      sessionId: 'session-1',
    });
    // One for the start, one for telling plugins about the new Session afterwards.
    expect(hoisted.acquireAuthoritativePluginRuntimeRegistryLease).toHaveBeenCalledTimes(2);
  });

  it('resolves configured Agent bootstrap ownership from the authoritative plugin runtime registry lease', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'configured',
        backendId: 'review-bot',
        configuredBackendId: 'review-bot',
      },
      sessionAttachPayload: null,
      catalogAgentId: null,
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );
    const releaseRuntimeRegistryLease = vi.fn(async () => {});
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry: createAdmittedRuntimeRegistry({
        'review-bot': 'active.plugin.review-bot',
      }),
      source: 'active',
      release: releaseRuntimeRegistryLease,
    });
    hoisted.resolveMergedContributionRegistry.mockResolvedValueOnce(createRegistryWithBackendOwners({
      'review-bot': 'stale.plugin.review-bot',
    }));
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'session-1',
    });

    await executeSpawnSessionRequest({
      ...createParams(),
      processEnv: {},
    });

    expect(hoisted.acquireAuthoritativePluginRuntimeRegistryLease).toHaveBeenCalledWith({
      happyHomeDir: '/tmp/happier-home',
    });
    expect(releaseRuntimeRegistryLease).toHaveBeenCalledTimes(1);
    expect(hoisted.resolveMergedContributionRegistry).not.toHaveBeenCalled();
  });

  it('uses an explicit initial transcript cursor only for the attach payload', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: 'session-1',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: { v: 2, encryptionMode: 'plain', lastObservedMessageSeq: 99 },
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { createSessionAttachFile } = await import('../sessionAttachFile');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(createSessionAttachFile).mockResolvedValueOnce({
      filePath: '/tmp/session-attach.json',
      cleanup: vi.fn(),
    });
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'session-1',
    });

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        ...createParams().options,
        resume: undefined,
        existingSessionId: 'session-1',
        initialTranscriptAfterSeq: 36,
      },
    });

    expect(result).toEqual({
      type: 'success',
      sessionId: 'session-1',
    });
    expect(createSessionAttachFile).toHaveBeenCalledWith(expect.objectContaining({
      happySessionId: 'session-1',
      payload: expect.objectContaining({
        encryptionMode: 'plain',
        lastObservedMessageSeq: 36,
        initialTranscriptAfterSeq: 36,
      }),
    }));
    expect(routeSpawnModeAndWaitForWebhook).toHaveBeenCalledWith(expect.objectContaining({
      trackedSpawnOptions: expect.not.objectContaining({
        initialTranscriptAfterSeq: expect.any(Number),
      }),
    }));
  });

  it('passes connected-service child selections into the spawn lifecycle wiring', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: null,
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { createSpawnLifecycleCallbacks } = await import('../spawn/createSpawnLifecycleCallbacks');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: '[{"kind":"group","serviceId":"openai-codex"}]',
      },
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'session-1',
    });

    await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        ...createParams().options,
        resume: undefined,
      },
    });

    expect(createSpawnLifecycleCallbacks).toHaveBeenCalledWith(expect.objectContaining({
      connectedServiceSelectionsEnvRaw: '[{"kind":"group","serviceId":"openai-codex"}]',
    }));
  });

  it.each([
    'enrolled', 'enrolled without the selected account', 'managed', 'managed existing clone', 'managed handed off',
    'managed existing clone reopened by a guest',
    'managed local seed', 'managed without Project files', 'managed explicit Copy once', 'managed explicit Sync',
    'missing managed owner', 'foreign managed requester',
  ] as const)('binds the Git account from the retained Session recipe for %s', async placement => {
    const handedOff = placement === 'managed handed off';
    const byGuest = placement === 'managed existing clone reopened by a guest';
    const existingClone = placement === 'managed existing clone' || byGuest || handedOff;
    const firstCheckoutPath = '/guest/.happier/workspaces/first-start';
    const withoutProjectFiles = placement === 'managed without Project files';
    const localSeed = placement === 'managed local seed' || withoutProjectFiles;
    const explicitSource = placement === 'managed explicit Copy once' || placement === 'managed explicit Sync';
    const hostingProvider = (GITHUB_PLUGIN_MANIFEST.contributes.scmHostingProviders ?? [])[0]!;
    const gitAccount = {
      service: {
        pluginId: GITHUB_PLUGIN_MANIFEST.id,
        localId: 'github-account',
      },
      accountId: 'enrolled-git-account',
    };
    const purpose = {
      consumer: {
        pluginId: GITHUB_PLUGIN_MANIFEST.id,
        localId: hostingProvider.id,
      },
      purpose: 'authentication',
    };
    const durableDefaultAccount = {
      service: gitAccount.service,
      accountId: 'durable-default-account',
    };
    let durableBindings: QualifiedConnectedAccountPurposeBindingsV1 = {
      v: 1,
      bindings: [{
        purpose,
        target: {
          kind: 'account',
          account: durableDefaultAccount,
        },
      }],
    };
    const materializeAccount: ConnectedAccountPurposeBindingOwnerDependencies['materializeAccount'] = vi.fn(async ({ account, request }) => {
      if (request.kind !== 'environment') throw new Error('Expected environment materialization');
      return {
        kind: 'environment' as const,
        env: Object.fromEntries(request.keys.map((key: string) => [key, `token:${account.accountId}`])),
      };
    });
    const resolveTarget: ConnectedAccountPurposeBindingOwnerDependencies['resolveTarget'] = vi.fn(async target =>
      target.kind === 'account' && placement !== 'enrolled without the selected account'
        ? { displayName: target.account.accountId, account: target.account }
        : null);
    const purposeBindingOwner = createConnectedAccountPurposeBindingOwner({
      store: {
        read: async () => durableBindings,
        update: async mutate => {
          durableBindings = mutate(durableBindings);
          return durableBindings;
        },
        subscribe: () => ({ dispose() {} }),
      },
      selectTarget: async () => {
        throw new Error('The Session recipe supplies the explicit Git account');
      },
      resolveTarget,
      materializeAccount,
      projectTargetAccounts: async () => {
        throw new Error('The selected Git account does not need a list operation');
      },
      assertTargetAccountMaterializable: async () => undefined,
    });
    const contributes = {
      ...createRegistryWithBackendOwners({ codex: 'happier.agent.codex' }),
      scmBackends: (GIT_PLUGIN_MANIFEST.contributes.scmBackends ?? []).map(backend => ({
        id: backend.id,
        provenance: 'first_party' as const,
        source: { kind: 'bundled' as const },
        pluginId: GIT_PLUGIN_MANIFEST.id,
        definition: ScmBackendContributionSchema.parse(backend),
      })),
      scmHostingProviders: [{
        id: hostingProvider.id,
        provenance: 'first_party' as const,
        source: { kind: 'bundled' as const },
        pluginId: GITHUB_PLUGIN_MANIFEST.id,
        definition: ScmHostingProviderContributionSchema.parse(hostingProvider),
      }],
    };
    hoisted.requireCatalogEntry.mockReturnValue({});
    const identity = {
      ok: true,
      normalizedExistingSessionId: 'enrolled-session-1',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: {
        v: 2,
        encryptionMode: 'plain',
        snapshot: {
          metadata: { v: 1 },
          metadataVersion: 1,
          agentState: null,
          agentStateVersion: 1,
          ownerMetadata: {
            v: 1,
            system: {
              sessionCreationCorrespondenceV1: {
                v: 1,
                recipe: withoutProjectFiles ? {} : {
                  projectFiles: {
                    kind: 'git_clone',
                    branch: 'main',
                    source: {
                      provider: {
                        id: GITHUB_SCM_HOSTING_PROVIDER_ID,
                        kind: 'github',
                        displayName: 'GitHub',
                        baseUrl: 'https://github.com',
                      },
                      repository: {
                        nameWithOwner: 'owner/enrolled-project',
                        cloneUrl: 'https://github.com/owner/enrolled-project.git',
                      },
                      protocol: 'https',
                    },
                    gitAccount,
                  },
                  // The first start made its checkout under a one-time launch key and recorded where.
                  // Policy put the Session in this sandbox; the reopening request below doesn't name it.
                  ...(existingClone ? { managedCreationOrigin: 'machine_policy', managedCreation: { homeId: 'fixture-home', managedId: 'guest',
                    controller: { machineId: 'fixture-machine', installationId: 'fixture-installation' } }, managedGitCheckout: { checkoutPath: firstCheckoutPath,
                    repository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/enrolled-project' },
                    targetWorkspace: { v: 2, kind: 'managed', serverId: 'fixture-home', workspaceId: 'first-checkout', managedId: 'guest',
                      controller: { machineId: 'fixture-machine', installationId: 'fixture-installation' }, rootPath: firstCheckoutPath },
                  } } : {}),
                },
              },
            },
          },
        },
      },
      catalogAgentId: 'codex',
    };
    // A reopened Session's complete private record arrives beside the attach snapshot.
    const { snapshot } = identity.sessionAttachPayload;
    const { buildSessionCreationCorrespondence } = await import('@/session/shared/sessionCreationCorrespondence');
    const ownerMetadata = existingClone ? { v: 1, system: { sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
      identity: { callerCreationNamespace: 'user', creationKey: 'existing-clone' },
      recipe: { execution: { machineId: 'fixture-machine', directory: { kind: 'path', path: '/repo' } }, organization: { folderId: null, tagIds: [] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        ...snapshot.ownerMetadata.system.sessionCreationCorrespondenceV1.recipe } as Parameters<typeof buildSessionCreationCorrespondence>[0]['recipe'],
    }) } } : undefined;
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce(ownerMetadata ? { ...identity, ownerMetadata,
      sessionAttachPayload: { ...identity.sessionAttachPayload, snapshot: { ...snapshot, ownerMetadata } } } : identity);
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({
      ok: true,
      directoryCreated: false,
    });
    const registry = createAdmittedRuntimeRegistry({ codex: 'happier.agent.codex' }, contributes);
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry,
      source: 'active',
      release: vi.fn(async () => undefined),
    });

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { createSessionAttachFile } = await import('../sessionAttachFile');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    vi.mocked(createSessionAttachFile).mockResolvedValueOnce({
      filePath: '/tmp/enrolled-session-1-attach.json',
      cleanup: vi.fn(async () => undefined),
    });
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(async () => {
      if (existingClone || localSeed) return { type: 'success', sessionId: 'enrolled-session-1' };
      const signal = new AbortController().signal;
      expect(await purposeBindingOwner.getBinding({
        purpose,
        serviceRefs: [gitAccount.service],
        sessionId: 'enrolled-session-1',
        signal,
      })).toMatchObject({ account: gitAccount });
      await expect(purposeBindingOwner.materialize({
        purpose,
        serviceRefs: [gitAccount.service],
        sessionId: 'enrolled-session-1',
        request: { kind: 'environment', keys: ['TOKEN'] },
        signal,
      })).resolves.toMatchObject({ env: { TOKEN: 'token:enrolled-git-account' } });
      expect(materializeAccount).toHaveBeenCalledWith(expect.objectContaining({
        account: gitAccount,
      }));
      expect(durableBindings).toEqual({
        v: 1,
        bindings: [{
          purpose,
          target: { kind: 'account', account: durableDefaultAccount },
        }],
      });
      return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
        errorMessage: 'fixture launch refusal',
      };
    });

    const managed = placement !== 'enrolled' && placement !== 'enrolled without the selected account';
    const ownerAccountId = 'host-account';
    const hostToken = `header.${Buffer.from(JSON.stringify({ sub: ownerAccountId })).toString('base64url')}.signature`;
    // A new guest workspace needs a clone. Stop at the native clone-parent
    // boundary, after the production spawn and SCM dispatch select its account.
    const nativeExec: ManagedSessionTarget['exec'] = vi.fn(async command => {
      if (command.startsWith('if [ -L ')) return { status: 0, stdout: localSeed || (existingClone && command.includes(firstCheckoutPath)) ? 'reused' : 'copy', stderr: '' };
      if (existingClone || localSeed) return { status: 0, stdout: '', stderr: '' };
      expect(command).toContain('mkdir -p');
      return { status: 1, stdout: '', stderr: '' };
    });
    const result = await executeSpawnSessionRequest({
      ...createParams(),
      organizationPolicy: { status: 'absent' },
      ...(managed ? {
        credentials: { ...createParams().credentials, token: hostToken },
        openManagedSessionTarget: async ({ lifetime }: ManagedSessionTargetRequest): Promise<ManagedSessionTarget> => ({
          id: 'managed:guest',
          lifetime,
          holderPath: '/guest/holder',
          helperPath: '/guest/helper',
          socketDirectory: '/guest/run',
          home: '/guest',
          platform: { os: 'linux' as const, arch: 'x64' as const, home: '/guest' },
          exec: nativeExec,
          putFile: async () => undefined,
          ensureWorkspaceRuntime: async () => ({ binaryPath: '/guest/happier' }),
          openChannel: () => { throw new Error('The test stops at the native clone-parent boundary'); },
        }),
        ...(placement === 'missing managed owner' ? {} : {
          prepareConnectedAccountOperationSelection: purposeBindingOwner.prepareOperationSelection,
        }),
      } : {}),
      options: {
        ...createParams().options,
        existingSessionId: 'enrolled-session-1',
        resume: undefined,
        ...(handedOff ? { attachMetadataIdentityPolicy: 'replace_with_runtime_identity' as const, handoffStateTransfer: 'transfer' as const } : {}),
        ...(localSeed ? { directory: tmpdir() } : {}),
        ...(managed && !existingClone ? { managedTargetPlacement: { managedId: 'guest', workspaceRoot: '/guest/project',
          ...((localSeed && !withoutProjectFiles) || explicitSource ? { projectFiles: placement === 'managed explicit Sync'
            ? { kind: 'sync' as const, mode: 'keep_synced' as const } : { kind: 'copy_once' as const } } : {}),
          ...(explicitSource ? { projectFilesSourceWorkspace: {
            serverId: 'fixture-home', machineId: 'source-machine', workspaceId: 'source-workspace', rootPath: '/source/project',
          } } : {}),
        } } : {}),
        ...(placement === 'foreign managed requester' || byGuest ? { requesterWorkAttributionV1: {
          serverId: 'fixture-home', machineId: 'fixture-machine', installationId: 'fixture-installation',
          accountId: 'other-account',
        } } : {}),
      },
      resolveManagedPurposeBindingIntentSelection:
        purposeBindingOwner.resolveBindingIntentSelection,
      activateSessionPurposeBindings:
        purposeBindingOwner.activateSessionPurposeBindings,
    });
    if (placement === 'enrolled without the selected account') {
      expect(result).toMatchObject({
        type: 'error',
        errorDetail: {
          kind: 'launch_error',
          code: 'connected_account_session_binding_unavailable',
          failureCause: { actionCause: { errorCode: 'plugin_host_access_resource_not_selected' } },
        },
      });
      return;
    }
    if (managed) {
      const scmActivations = registry.activateContributionsOnDemand.mock.calls.flatMap(([demands]) =>
        demands.filter(({ family }) => family === 'scmHostingProviders' || family === 'scmBackends').map(({ family }) => family));
      const expectedScmActivations = placement === 'managed'
        ? ['scmHostingProviders', 'scmBackends']
        : localSeed
          // Seed planning and the retained-copy observation each read the SCM backend.
          ? ['scmBackends', 'scmBackends']
          : [];
      expect(scmActivations).toEqual(expectedScmActivations);
      if (byGuest) {
        // The owner's Git account is not the guest's, so nothing starts, least of all on the owner's Machine.
        expect(result).toMatchObject({ type: 'error', errorDetail: { kind: 'launch_error',
          code: 'project_files_connected_account_selection_unavailable' } });
        expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
        return;
      }
      if (existingClone || localSeed) {
        // The guest already holds this copy, so the start says that it went on there.
        expect(result).toEqual({ type: 'success', sessionId: 'enrolled-session-1',
          ...(localSeed ? { retainedCopy: expect.objectContaining({ folder: expect.stringContaining('/guest/.happier/workspaces/') }) } : {}) });
        expect(routeSpawnModeAndWaitForWebhook).toHaveBeenCalledOnce();
        if (handedOff) {
          // It runs in its new place, and only then is the old one ended in its record.
          expect(nativeExec).not.toHaveBeenCalled();
          expect(committedSessionNetwork.fetchSessionByIdCompat.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
            vi.mocked(routeSpawnModeAndWaitForWebhook).mock.invocationCallOrder[0]!);
        } else if (existingClone) {
          expect(JSON.stringify(vi.mocked(routeSpawnModeAndWaitForWebhook).mock.calls[0])).toContain(`\\"targetRoot\\":\\"${firstCheckoutPath}\\"`);
        }
        return;
      }
      if (explicitSource) {
        expect(result).toMatchObject({ type: 'error', errorDetail: { kind: 'launch_error', code: 'workspace_sync_unavailable' } });
        return;
      }
      expect(result).toMatchObject({ type: 'error', errorDetail: { kind: 'launch_error',
        code: placement === 'managed' ? 'workspace_source_operation_unavailable'
          : 'project_files_connected_account_selection_unavailable',
      } });
      expect(nativeExec).toHaveBeenCalledTimes(placement === 'managed' ? 1 : 0);
      if (placement === 'managed') {
        expect(vi.mocked(resolveTarget).mock.lastCall?.[0]).toEqual({ kind: 'account', account: gitAccount });
      }
      return;
    }
    expect(result).toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
      errorMessage: 'fixture launch refusal',
    });
  });

  // The legacy service-keyed request-auth certificate is host-private and
  // belongs only to the retained first-party legacy adapter. Production
  // projects that fact as the catalog entry's declared legacy
  // `connectedServiceIds`; an installed external Agent that names the same
  // built-in service must reach spawn without them and stay unmarked.
  it.each([
    {
      label: 'retained first-party legacy adapter',
      catalogEntry: { connectedServiceIds: ['openai-codex'] },
      expectLegacyServiceKeyedCompatibility: true,
    },
    {
      label: 'installed external Agent',
      catalogEntry: {},
      expectLegacyServiceKeyedCompatibility: false,
    },
    {
      label: 'direct Team resource default',
      catalogEntry: {},
      expectLegacyServiceKeyedCompatibility: false,
      directMaterialResourceId: 'team-resource-a',
    },
  ])('activates one canonical Agent session lease before spawn and retires it on launch refusal ($label)', async ({ catalogEntry, expectLegacyServiceKeyedCompatibility, directMaterialResourceId }) => {
    const events: string[] = [];
    const agentPurpose = {
      consumer: { pluginId: 'happier.agent.pi', localId: 'pi' },
      purpose: 'openai-codex-model-request',
    };
    const agentPurposeBinding = {
      purpose: agentPurpose,
      target: {
        kind: 'account' as const,
        account: {
          service: {
            pluginId: 'happier.agent.codex',
            localId: 'openai-codex',
          },
          accountId: 'codex-work',
        },
      },
    };
    const agentRequestAuthUse = {
      purpose: agentPurpose,
      materialization: {
        kind: 'httpHeaders' as const,
        origin: 'https://chatgpt.com',
        headerNames: ['authorization', 'chatgpt-account-id'],
      },
    };
    const managedPurpose = {
      consumer: {
        pluginId: 'happier.provider.cliproxyapi',
        localId: 'cliproxyapi',
      },
      purpose: 'openai-upstream',
    };
    const directMaterialOrigins = directMaterialResourceId
      ? [{
          purpose: agentPurpose,
          resourceId: directMaterialResourceId,
          disclosedMember: agentPurposeBinding.target.account,
        }]
      : undefined;
    hoisted.requireCatalogEntry.mockReturnValue(catalogEntry);
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: 'session-1',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'pi',
      },
      sessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      catalogAgentId: 'pi',
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({
      ok: true,
      directoryCreated: false,
    });
    const agentRuntimesByAgentId = new Map();
    const activateContributionsOnDemand = vi.fn(async () => {
      agentRuntimesByAgentId.set('pi', {
        ...createAdmittedRuntimeRegistry({ pi: 'happier.agent.pi' }).agentRuntimesByAgentId.get('pi'),
        pluginId: 'happier.agent.pi',
        pluginVersion: '1.0.0',
        agentId: 'pi',
        occurrenceId: 'pi-occurrence',
        sourceCustody: {
          kind: 'managed' as const,
          immutableGenerationId: 'agent-immutable-pi',
          installSource: 'localPath' as const,
        },
        hasPrimaryRuntime: true,
        retirementSignal: new AbortController().signal,
      });
      return [];
    });
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry: {
        ...createAdmittedRuntimeRegistry({ pi: 'happier.agent.pi' }),
        contributes: {
          ...createRegistryWithBackendOwners({ pi: 'happier.agent.pi' }),
          agentDefinitionsById: new Map([['pi', {
            id: 'pi',
            identity: { pluginId: 'happier.agent.pi', localId: 'pi' },
            pluginId: 'happier.agent.pi',
            provenance: 'first_party' as const,
            source: { kind: 'bundled' as const },
            richDefinition: {
              provenance: 'first_party' as const,
              definition: {
                id: 'pi',
                title: { key: 'agents.pi.title', fallback: 'Pi' },
                runtime: { kind: 'custom' as const },
                primary: 'sessions' as const,
                capabilities: {
                  sessions: {
                    open: ['create' as const],
                    delivery: ['newTurn' as const],
                    cancel: true,
                  },
                },
                connectedAccounts: [{
                  purpose: 'openai-codex-model-request',
                  service: {
                    pluginId: 'happier.agent.codex',
                    localId: 'openai-codex',
                  },
                  materializationKinds: ['httpHeaders'],
                }],
              },
            },
            catalogEntry: {
              connectedAccountRequestAuthUses: [{
                purpose: agentPurpose.purpose,
                materialization: agentRequestAuthUse.materialization,
              }],
            },
          }]]),
        },
        agentRuntimesByAgentId,
        runtimeCapabilitiesByPluginId: new Map([[
          'happier.agent.pi',
          new Set(['agents', 'sessionHooks']),
        ]]),
        activateContributionsOnDemand,
      },
      source: 'active',
      release: vi.fn(async () => undefined),
    });

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { resolveConnectedServiceAuthForSpawn } = await import('../connectedServices/resolveConnectedServiceAuthForSpawn');
    const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
    const { createSessionAttachFile } = await import('../sessionAttachFile');
    vi.mocked(createSessionAttachFile).mockResolvedValueOnce({
      filePath: '/tmp/session-1-attach.json',
      cleanup: vi.fn(async () => undefined),
    });
    vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReturnValue(true);
    vi.mocked(resolveConnectedServiceAuthForSpawn).mockResolvedValueOnce({
      env: {},
      targetMaterializedRoot: '/tmp/pi-stable-home',
      requestAuthMaterializedRoot: '/tmp/pi-materialized',
      cleanupOnFailure: null,
      cleanupOnExit: null,
      connectedServicesBindings: {
        v: 2,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'profile',
            profileId: 'codex-work',
          },
        },
      },
      requestAuthPurposeBindings: [agentPurposeBinding],
      qualifiedPurposeBindingSnapshot: {
        purposes: [agentPurposeBinding.purpose],
        bindings: [agentPurposeBinding],
        requestAuthUses: [agentRequestAuthUse],
        ...(directMaterialOrigins ? { directMaterialOrigins } : {}),
      },
    });
    vi.mocked(resolveSpawnChildEnvironment).mockImplementationOnce(async () => {
      events.push('child-environment');
      return {
        ok: true,
        cleanupOnFailure: null,
        cleanupOnExit: null,
        expandedEnvironmentVariables: {},
        extraEnvForChild: {},
      };
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(async () => {
      events.push('spawn');
      return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
        errorMessage: 'fixture launch refusal',
      };
    });
    const descriptor = {
      path: '/tmp/pi-materialized/.happier/request-auth-capability.json',
      materializationId: 'csm_pi_request_auth',
      subjectScopeDigest: 'a'.repeat(64),
      capabilityDigest: 'b'.repeat(64),
    };
    const requestAuthRegistry = {
      activate: vi.fn(async (input) => {
        events.push('activate');
        expect(input.subject.resolvePurposeUse(agentPurpose)).toEqual({
          binding: agentPurposeBinding,
          use: agentRequestAuthUse,
        });
        expect(input.subject.resolvePurposeUse(managedPurpose)).toBeNull();
        expect(input.subject.listPurposeUses()).toEqual([{
          binding: agentPurposeBinding,
          use: agentRequestAuthUse,
        }]);
        return descriptor;
      }),
      retire: vi.fn(async () => undefined),
    };
    const purposeLease = createSpawnPurposeBindingOwner().activateSessionPurposeBindings({
      sessionId: 'session-1',
      purposes: [agentPurpose],
      bindings: [agentPurposeBinding],
      ...(directMaterialOrigins ? { directMaterialOrigins } : {}),
    });
    const sessionPurposeBindingSubject = { ...purposeLease, dispose: vi.fn(purposeLease.dispose) };
    const activateSessionPurposeBindings = vi.fn(() => {
      events.push('lease');
      return sessionPurposeBindingSubject;
    });

    await expect(executeSpawnSessionRequest({
      ...createParams(),
      options: {
        directory: '/tmp/project',
        existingSessionId: 'session-1',
        backendTarget: {
          kind: 'backend',
          backendId: 'pi',
          sourceKind: 'built_in',
        },
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'profile',
              profileId: 'codex-work',
            },
          },
        },
        connectedServiceMaterializationIdentityV1: {
          v: 1,
          id: 'csm_pi_request_auth',
          createdAt: 1,
          source: 'first_spawn',
        },
      },
      connectedAccountRequestAuthRegistry: requestAuthRegistry,
      connectedAccountRequestAuthHttpPort: 18_765,
      activateSessionPurposeBindings,
    })).resolves.toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
      errorMessage: 'fixture launch refusal',
    });

    expect(events.slice(0, 4)).toEqual([
      'lease',
      'activate',
      'child-environment',
      'spawn',
    ]);
    expect(activateContributionsOnDemand).toHaveBeenCalledWith([{
      pluginId: 'happier.agent.pi',
      family: 'agents',
      localId: 'pi',
    }]);
    expect(activateSessionPurposeBindings).toHaveBeenCalledWith({
      sessionId: 'session-1',
      purposes: [agentPurpose],
      bindings: [agentPurposeBinding],
      ...(directMaterialOrigins ? { directMaterialOrigins } : {}),
    });
    expect(requestAuthRegistry.activate).toHaveBeenCalledWith({
      subject: expect.objectContaining({ subjectId: 'agent-session:session-1', modelSourceSessionId: 'session-1' }),
      materializedRootDir: '/tmp/pi-materialized',
      materializationId: 'csm_pi_request_auth',
      httpPort: 18_765,
    });
    const activatedSubject = requestAuthRegistry.activate.mock.calls[0]?.[0]?.subject as
      | Readonly<{ legacyServiceKeyedCompatibility?: true }>
      | undefined;
    expect(activatedSubject?.legacyServiceKeyedCompatibility).toBe(
      expectLegacyServiceKeyedCompatibility ? true : undefined,
    );
    expect(requestAuthRegistry.retire).toHaveBeenCalledWith(descriptor);
    expect(sessionPurposeBindingSubject.dispose).toHaveBeenCalledTimes(1);
  });

   it('uses one generated connected-service materialization identity for first-spawn materialization and tracked re-entry state', async () => {
    const ambientMaterializationIdentity = {
      v: 1,
      id: 'csm_ambient_daemon_process_env',
      createdAt: 123,
      source: 'daemon_process_env',
    };
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: null,
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { createSpawnLifecycleCallbacks } = await import('../spawn/createSpawnLifecycleCallbacks');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { resolveConnectedServiceAuthForSpawn } = await import('../connectedServices/resolveConnectedServiceAuthForSpawn');
    const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
    const { buildTrackedSessionRespawnEnvironmentVariables } = await import('../processSupervision/sessionRunnerRespawnDescriptor');
    vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReturnValue(true);
    vi.mocked(resolveConnectedServiceAuthForSpawn).mockResolvedValueOnce({
      env: {},
      cleanupOnFailure: null,
      cleanupOnExit: null,
      connectedServicesBindings: { v: 2, bindingsByServiceId: {} },
      qualifiedPurposeBindingSnapshot: null,
    });
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(buildTrackedSessionRespawnEnvironmentVariables).mockReturnValueOnce({});
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'session-1',
    });

    await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'profile',
              profileId: 'work',
            },
          },
        },
      },
      processEnv: {
        [HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY]:
          JSON.stringify(ambientMaterializationIdentity),
      },
    });

    const materializationKey = vi.mocked(resolveConnectedServiceAuthForSpawn).mock.calls[0]?.[0].materializationKey;
    expect(materializationKey).toEqual(expect.stringMatching(/^csm_/));
    expect(materializationKey).not.toBe(ambientMaterializationIdentity.id);
    expect(materializationKey).not.toEqual(expect.stringMatching(/^spawn-/));
    expect(resolveSpawnChildEnvironment).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({
        connectedServiceMaterializationIdentityV1: expect.objectContaining({
          id: materializationKey,
          source: 'first_spawn',
        }),
      }),
    }));
    expect(createSpawnLifecycleCallbacks).toHaveBeenCalledWith(expect.objectContaining({
      materializationKey,
    }));
    expect(buildTrackedSessionRespawnEnvironmentVariables).toHaveBeenCalledWith(expect.objectContaining({
      extraEnvForChild: expect.objectContaining({
        [HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY]: expect.stringContaining(String(materializationKey)),
      }),
    }));
    expect(routeSpawnModeAndWaitForWebhook).toHaveBeenCalledWith(expect.objectContaining({
      trackedSpawnOptions: expect.objectContaining({
        connectedServiceMaterializationIdentityV1: expect.objectContaining({
          id: materializationKey,
        }),
      }),
      extraEnvForChildWithMessage: expect.objectContaining({
        [HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY]: expect.stringContaining(String(materializationKey)),
      }),
    }));
  });

  it.each(['set', 'unset'])('starts with the exact Preset key when its referenced name is %s', async reference => {
    await setAccountSnapshot({ settings: {} });
    const { input, routeSpawnModeAndWaitForWebhook } = await prepareAdmittedAgentStart('kimi', 'kimi-session');
    const executableName = 'kimi-${SPAWN_REFERENCE}';
    const windows = process.platform === 'win32';
    const fixturePath = await writeKimiFixture({
      dir: input.options.directory,
      name: windows ? 'kimi-readiness.cjs' : executableName,
      acpMode: 'current',
      surface: 'supported',
      version: '0.1.1',
      invocationLog: join(input.options.directory, 'kimi-probes.jsonl'),
    });
    const savedKey = windows ? await writeExecutableShim({
      dir: input.options.directory,
      fileName: `${executableName}.cmd`,
      contents: `@echo off\r\n"${process.execPath}" "${fixturePath}" %*\r\n`,
    }) : fixturePath;
    const secretRef = 'happier:shared-secret:v1:spawn-fixture';
    profileRows = [{ id: 'saved-key', revision: 1, content: { t: 'plain', v: { v: 1, id: 'saved-key', enabled: true,
      promptStack: [], skillSeeds: [], secretBindings: { KIMI_API_KEY: secretRef, HAPPIER_KIMI_PATH: secretRef },
      definition: { kind: 'legacy', profile: AIBackendProfileSchema.parse({ id: 'saved-key', name: 'Saved key',
        envVarRequirements: [{ name: 'KIMI_API_KEY', kind: 'secret', required: true },
          { name: 'HAPPIER_KIMI_PATH', kind: 'secret', required: true }] }) } } } }];
    await serveSpawnFixtureSecret(savedKey);
    const processEnv = { ...input.processEnv, HAPPIER_JS_RUNTIME_PATH: process.execPath,
      MOONSHOT_API_KEY: 'synthetic-exported-key',
      ...(reference === 'set' ? { SPAWN_REFERENCE: 'ambient-reference' } : {}),
      SPAWN_ORDINARY: 'expanded-value' };
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const backendTargets = await import('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    const actualBackendTargets = await vi.importActual<typeof backendTargets>('@/session/backendTargets/resolveConcreteBackendTargetRefs');

    await vi.mocked(backendTargets.resolveConcreteBackendTargetRefV2).withImplementation(
      actualBackendTargets.resolveConcreteBackendTargetRefV2,
      async () => {
        const result = await executeSpawnSessionRequest({ ...input,
          processEnv,
          options: { ...input.options, profileId: 'saved-key', environmentVariables: { ORDINARY_VALUE: '${SPAWN_ORDINARY}' },
            spawnActionContext: { admittedPresetSecretBindingsV1: {
            requirements: [{ name: 'KIMI_API_KEY', required: true }, { name: 'HAPPIER_KIMI_PATH', required: true }],
            bindings: { KIMI_API_KEY: { ref: secretRef }, HAPPIER_KIMI_PATH: { ref: secretRef } } } } } });
        expect(result, JSON.stringify(result)).toMatchObject({ type: 'success' });
      },
    );
    const launch = vi.mocked(routeSpawnModeAndWaitForWebhook).mock.calls.at(-1)?.[0];
    const { buildSpawnChildProcessEnv } = await import('../spawn/buildSpawnChildProcessEnv');
    if (!launch) throw new Error('Expected the Session runner to launch');
    const runnerEnvironment = buildSpawnChildProcessEnv({
      processEnv, extraEnv: launch.extraEnvForChildWithMessage, unsetEnvKeys: launch.unsetEnvKeys,
    });
    expect(runnerEnvironment).toMatchObject({
      KIMI_API_KEY: savedKey, HAPPIER_KIMI_PATH: savedKey, ORDINARY_VALUE: 'expanded-value',
    });
    expect(runnerEnvironment).not.toHaveProperty('MOONSHOT_API_KEY');
  });

  it.each([
    ['the released address and model', {}, 'https://api.deepseek.com/anthropic', 'deepseek-reasoner'],
    ['the address and model of this computer', { DEEPSEEK_BASE_URL: 'https://gateway.example.test/anthropic', DEEPSEEK_MODEL: 'own-model' },
      'https://gateway.example.test/anthropic', 'own-model'],
  ])('starts a DeepSeek Preset kept from 0.2 with its Saved Secret and %s', async (_name, machineEnvironment, address, model) => {
    await setAccountSnapshot({ settings: { favoriteProfiles: ['deepseek'] } });
    const { input, routeSpawnModeAndWaitForWebhook } = await prepareAdmittedAgentStart('claude', 'claude-deepseek-preset');
    const { readLegacyProviderBuiltInProfilesV1 } = await import('@happier-dev/protocol/profiles/read');
    const [profile] = readLegacyProviderBuiltInProfilesV1(new Set(['deepseek']), new Set());
    const secretRef = 'happier:shared-secret:v1:spawn-fixture';
    profileRows = [{ id: 'deepseek', revision: 1, content: { t: 'plain', v: { v: 1, id: 'deepseek', enabled: true,
      promptStack: [], skillSeeds: [], secretBindings: { DEEPSEEK_AUTH_TOKEN: secretRef }, definition: { kind: 'legacy', profile } } } }];
    await serveSpawnFixtureSecret('synthetic-saved-token');
    const cli = await writeExecutableShim({ dir: input.options.directory, fileName: process.platform === 'win32' ? 'claude.cmd' : 'claude',
      contents: process.platform === 'win32' ? '@echo off\r\necho 2.1.0\r\n' : "#!/bin/sh\necho '2.1.0'\n" });
    const processEnv = { ...input.processEnv, HAPPIER_CLAUDE_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath, ...machineEnvironment };
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const backendTargets = await import('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    const actualBackendTargets = await vi.importActual<typeof backendTargets>('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockClear();
    await vi.mocked(backendTargets.resolveConcreteBackendTargetRefV2).withImplementation(
      actualBackendTargets.resolveConcreteBackendTargetRefV2,
      async () => {
        const result = await executeSpawnSessionRequest({ ...input, processEnv, options: { ...input.options, profileId: 'deepseek',
          spawnActionContext: { admittedPresetSecretBindingsV1: { requirements: [{ name: 'DEEPSEEK_AUTH_TOKEN', required: true }],
            bindings: { DEEPSEEK_AUTH_TOKEN: { ref: secretRef } } } } } });
        expect(result, JSON.stringify(result)).toMatchObject({ type: 'success' });
      },
    );
    const launch = vi.mocked(routeSpawnModeAndWaitForWebhook).mock.calls.at(-1)?.[0];
    if (!launch) throw new Error('Expected the Session runner to launch');
    const { buildSpawnChildProcessEnv } = await import('../spawn/buildSpawnChildProcessEnv');
    expect(buildSpawnChildProcessEnv({ processEnv, extraEnv: launch.extraEnvForChildWithMessage, unsetEnvKeys: launch.unsetEnvKeys }))
      .toMatchObject({ ANTHROPIC_BASE_URL: address, ANTHROPIC_AUTH_TOKEN: 'synthetic-saved-token', ANTHROPIC_MODEL: model });
  });

  // An Agent's Action, a Workflow and the terminal choose no mode, so the Account's own setting has to decide at the start.
  it.each([
    ['opencode', 'opencodeBackendMode', 'server', ['HAPPIER_OPENCODE_PATH']],
    ['codex', 'codexBackendMode', 'appServer', ['HAPPIER_CODEX_PATH', 'HAPPIER_CODEX_ACP_BIN']],
  ])('starts %s in the mode the Account chose, and says so when that choice cannot be read', async (agentId, settingId, other, cliKeys) => {
    const start = async (name: string, record: PluginAccountSettingsRecordRead, picked?: string, endpoint?: string) => {
      const { input, routeSpawnModeAndWaitForWebhook } = await prepareAdmittedAgentStart(agentId, `${agentId}-${name}`, {
        bindOperation: async () => ({
          readRecord: async () => record,
          writeRecord: async () => { throw new Error('A start must not write the Account settings'); },
        }),
      });
      const cli = await writeExecutableShim({ dir: input.options.directory, fileName: process.platform === 'win32' ? `${agentId}.cmd` : agentId,
        contents: process.platform === 'win32' ? '@echo off\r\necho 1.0.0\r\n' : "#!/bin/sh\necho '1.0.0'\n" });
      const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
      const backendTargets = await import('@/session/backendTargets/resolveConcreteBackendTargetRefs');
      const actualBackendTargets = await vi.importActual<typeof backendTargets>('@/session/backendTargets/resolveConcreteBackendTargetRefs');
      vi.mocked(routeSpawnModeAndWaitForWebhook).mockClear();
      let result: Awaited<ReturnType<typeof executeSpawnSessionRequest>> | undefined;
      await vi.mocked(backendTargets.resolveConcreteBackendTargetRefV2).withImplementation(
        actualBackendTargets.resolveConcreteBackendTargetRefV2,
        async () => {
          result = await executeSpawnSessionRequest({ ...input,
            processEnv: { ...input.processEnv, ...Object.fromEntries(cliKeys.map(key => [key, cli])), HAPPIER_JS_RUNTIME_PATH: process.execPath },
            options: { ...input.options, ...(picked ? { sessionConfigOptionOverrides: { v: 1 as const, updatedAt: 1,
              overrides: { [settingId]: { value: picked, updatedAt: 1 },
                ...(endpoint ? { opencodeServerBaseUrl: { value: endpoint, updatedAt: 1 } } : {}) } } } : {}) } });
        },
      );
      const launches = vi.mocked(routeSpawnModeAndWaitForWebhook).mock.calls;
      const agent = launches.at(-1)?.[0].terminalPresentation?.runtimeDescriptorV1?.agent;
      return { result, launches: launches.length, mode: agent?.backendMode, agent };
    };

    const followed = await start('followed', { status: 'present', revision: 1, values: { [settingId]: 'acp' } });
    expect(followed.mode, JSON.stringify(followed.result)).toBe('acp');

    const noSettings = { status: 'unavailable' } as const;
    if (agentId === 'opencode') {
      const modeOnly = await start('mode-only', noSettings, other);
      expect(modeOnly).toMatchObject({ launches: 0, result: { type: 'error',
        errorDetail: { code: 'plugin_settings_persistence_unavailable' } } });
    }
    const endpoint = agentId === 'opencode' ? 'http://127.0.0.1:4096/explicit' : undefined;
    const picked = await start('picked', noSettings, other, endpoint);
    expect(picked.mode, JSON.stringify(picked.result)).toBe(other);
    if (endpoint) expect(picked.agent).toMatchObject({ serverBaseUrl: endpoint, serverBaseUrlExplicit: true });

    const unread = await start('unread', { status: 'unavailable' });
    expect(unread).toMatchObject({ launches: 0, result: { type: 'error', errorMessage: expect.stringContaining('settings') } });
  });

  it.each([
    ['on the server address the Account saved for this Home', {}, 'http://127.0.0.1:4096/'],
    ['on a server Happier runs when it uses a Connected Account', { connectedServices: { v: 2 as const, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' } } } }, undefined],
    ['on a server Happier runs when it uses a Provider model', { machineId: 'machine-a', modelSelection: { v: 1 as const, updatedAt: 1, ref: {
      agentTargetKey: 'agent:happier.agent.opencode/opencode', providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'), modelId: 'model-a' } } }, undefined],
    ['on a server Happier runs when it may use no tools', { allowedTools: [], unlistedTools: 'deny' as const }, undefined],
  ])("starts an Agent's OpenCode Session %s", async (_case, asked, serverBaseUrl) => {
    const { configuration } = await import('@/configuration');
    const { input, routeSpawnModeAndWaitForWebhook } = await prepareAdmittedAgentStart('opencode', 'opencode-own-server', {
      bindOperation: async () => ({
        readRecord: async () => ({ status: 'present', revision: 1, values: { opencodeServerBaseUrlByServerIdV1: {
          [configuration.activeServerId]: 'http://127.0.0.1:4096', 'another-home': 'http://127.0.0.1:4097' } } }),
        writeRecord: async () => { throw new Error('A start must not write the Account settings'); },
      }),
    });
    const cli = await writeExecutableShim({ dir: input.options.directory, fileName: process.platform === 'win32' ? 'opencode.cmd' : 'opencode',
      contents: process.platform === 'win32' ? '@echo off\r\necho 1.0.0\r\n' : "#!/bin/sh\necho '1.0.0'\n" });
    if ('connectedServices' in asked) {
      const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
      const actual = await vi.importActual<typeof import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn')>('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
      vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockImplementation(actual.shouldResolveConnectedServiceAuthForSpawn);
    }
    if ('modelSelection' in asked) {
      await configureProviderBoundExistingSessionSpawn({ materialization: 'spawnEnv' });
      hoisted.resolveSpawnBackendIdentity.mockReset().mockResolvedValue({ ok: true, normalizedExistingSessionId: '', effectiveResume: '',
        effectiveBackendTargetV2: input.options.backendTarget, sessionAttachPayload: null, catalogAgentId: 'opencode' });
      hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockReset().mockResolvedValue({
        registry: admittedAgentFixture!.registry, source: 'active', release: async () => {} });
      hoisted.requireCatalogEntry.mockReturnValue(admittedAgentFixture!.registry.contributes.catalogEntriesById.opencode);
    }
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const backendTargets = await import('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    const actualBackendTargets = await vi.importActual<typeof backendTargets>('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockClear();
    await vi.mocked(backendTargets.resolveConcreteBackendTargetRefV2).withImplementation(
      actualBackendTargets.resolveConcreteBackendTargetRefV2,
      async () => {
        const result = await executeSpawnSessionRequest({ ...input, resolveProvidersFeatureEnabled: async () => true, options: { ...input.options, ...asked },
          processEnv: { ...input.processEnv, HAPPIER_OPENCODE_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath } });
        expect(result, JSON.stringify(result)).toMatchObject({ type: 'success' });
      },
    );
    const launch = vi.mocked(routeSpawnModeAndWaitForWebhook).mock.calls.at(-1)?.[0];
    // A later start on OpenCode's own sign-in looks for the conversation in the person's own folder.
    if ('modelSelection' in asked) {
      const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
      const environments = vi.mocked(resolveSpawnChildEnvironment).mock.calls;
      expect(environments).not.toHaveLength(0);
      for (const [child] of environments) expect(child.connectedServiceAuth?.env ?? {}).not.toHaveProperty('XDG_DATA_HOME');
    }
    const agent = launch?.terminalPresentation?.runtimeDescriptorV1?.agent;
    if (serverBaseUrl) expect(agent).toMatchObject({ backendMode: 'server', serverBaseUrl, serverBaseUrlExplicit: true });
    else expect(agent ?? {}).not.toHaveProperty('serverBaseUrl');
  });

  it('starts fresh Devin Cloud without its native CLI and refuses the same local selection', async () => {
    const { input, getOrCreateSession, routeSpawnModeAndWaitForWebhook } = await prepareAdmittedAgentStart('devin', 'devin-cloud-session');
    const backendTargets = await import('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    const actualBackendTargets = await vi.importActual<typeof backendTargets>('@/session/backendTargets/resolveConcreteBackendTargetRefs');
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');

    const local = await executeSpawnSessionRequest(input);
    expect(local, JSON.stringify(local)).toMatchObject({ type: 'error', errorCode: 'agent_cli_missing' });
    expect(getOrCreateSession).not.toHaveBeenCalled();
    expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();

    await vi.mocked(backendTargets.resolveConcreteBackendTargetRefV2).withImplementation(
      actualBackendTargets.resolveConcreteBackendTargetRefV2,
      async () => {
        const cloud = await executeSpawnSessionRequest({ ...input, options: { ...input.options,
          runtimeDescriptorV1: { v: 1, agentId: 'devin', agent: { source: 'cloud', organizationId: 'org-fixture', repo: 'fixture/repo' } },
        } });
        expect(cloud, JSON.stringify(cloud)).toMatchObject({ type: 'success', sessionId: 'devin-cloud-session' });
      },
    );
    expect(getOrCreateSession).toHaveBeenCalledTimes(1);
    expect(routeSpawnModeAndWaitForWebhook).toHaveBeenCalledTimes(1);
  });

  describe('a fresh launch selecting directly delivered Team material', () => {
    const purpose = { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' };
    const teamSlotBinding = {
      v: 1 as const,
      slot: { kind: 'connected_service_purpose' as const, purpose },
      resourceId: 'resource-1',
      expectedResourceRevision: 3,
      deliveryMode: 'direct' as const,
      teamId: 'team-1',
    };
    const directTeamOptions = {
      directory: '/tmp/project',
      backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
      spawnNonce: 'nonce-direct-team',
      connectedServices: {
        v: 2 as const,
        bindingsByServiceId: {
          'happier.agent.codex/openai-codex': {
            source: 'team_resource' as const,
            resourceId: 'resource-1',
            deliveryMode: 'direct' as const,
            disclosedMember: {
              service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
              accountId: 'source-member',
            },
          },
        },
      },
      teamCredentialBindings: [teamSlotBinding],
      primaryTeamId: 'team-1',
    };

    async function arrangeCommittedLaunch(providerPluginIds: readonly string[] = [], withdrawnRetainedSessionId?: string) {
      const projection = await vi.importActual<typeof import('@/plugins/projection/registry/createResolvedContributionRegistry')>('@/plugins/projection/registry/createResolvedContributionRegistry');
      hoisted.resolveMergedContributionRegistry.mockImplementation(projection.resolveMergedContributionRegistry);
      admittedAgentFixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
        pluginIds: ['happier.agent.codex', ...providerPluginIds], accountStorageDependencies: { readCredentials: async () => null },
      } });
      hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
        registry: admittedAgentFixture.registry, source: 'active', release: vi.fn(async () => undefined),
      });
      const codexPath = await writeExecutableShim({ dir: admittedAgentFixture.happyHomeDir,
        fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
        contents: process.platform === 'win32' ? '@echo off\r\necho codex-cli 0.160.0\r\n' : '#!/bin/sh\necho codex-cli 0.160.0\n',
      });
      const teamsRead = bindHomeDomainActionHttpRequestV1('teams.list', { v: 1, scope: 'member', archived: 'active' });
      const resourcesRead = bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', { teamId: 'team-1' });
      // These recipient-safe Home projections drive the real Team selection
      // normalization before the Session creation transaction below.
      vi.spyOn(axios, 'request').mockImplementation(async request => {
        const path = new URL(String(request.url)).pathname;
        if (path === teamsRead.path) return homeResponse(TeamsPageV1Schema.parse({ items: [{
          id: 'team-1', name: 'Work', description: null, logo: null, archivedAt: null, recovery: null,
          policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
            defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null },
          viewerRole: 'member', capabilities: NO_TEAM_CAPABILITIES_V1, admission: resolveTeamAdmissionProjectionV1(), counts: null,
        }], nextCursor: null }));
        // Both discovery forms admit the connection and provide no selectable model.
        const page = { resources: [{
          id: 'resource-1', teamId: 'team-1', displayName: { content: { t: 'plain', v: 'Team account' }, recipientEnvelope: null }, resourceRevision: 3,
          readiness: { kind: 'available' }, recoveryAction: null, mayBroker: false, mayReceiveDirect: true,
          directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', providerModels: [],
          connectedServiceSelections: Object.values(directTeamOptions.connectedServices.bindingsByServiceId),
          sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
        }], nextCursor: null };
        if (path === resourcesRead.path) return homeResponse(page);
        if (path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
          const discovery = TeamCredentialResourceDiscoverInputV1Schema.parse(request.data);
          const { applications } = discovery;
          if (withdrawnRetainedSessionId) {
            expect(discovery).toMatchObject({ resourceIds: ['resource-1'], includeAccountShares: true });
            const withdrawnPage = { resources: [], nextCursor: null };
            return homeResponse({ ...withdrawnPage, failures: [],
              ...(applications ? { applicationPages: applications.map(() => withdrawnPage) } : {}) });
          }
          return homeResponse({ ...page, failures: [], ...(applications ? { applicationPages: applications.map(() => page) } : {}) });
        }
        throw new Error(`Unexpected Team Home request in spawn fixture: ${path}`);
      });
      hoisted.requireCatalogEntry.mockReturnValue({});
      hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
        ok: true,
        normalizedExistingSessionId: withdrawnRetainedSessionId ?? '',
        effectiveResume: '',
        effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
        sessionAttachPayload: null,
        catalogAgentId: 'codex',
      });
      hoisted.ensureSessionDirectory.mockImplementationOnce(async () => ({ ok: true, directoryCreated: false }));
      const getOrCreateSession = await serveSessionBirth('session-committed', '/tmp/happier-home/attach/session-committed.json');
      committedSessionNetwork.setSessionArchivedStateById.mockResolvedValue({ archivedAt: 1 });
      const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
      vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReturnValue(true);
      return { getOrCreateSession, processEnv: { HAPPIER_CODEX_PATH: codexPath, PATH: '' } };
    }

    it('records one typed Team refusal before Session creation without logging launch content', async () => {
      const { getOrCreateSession, processEnv } = await arrangeCommittedLaunch(['happier.provider.openai']);
      const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
      const { logger } = await import('@/ui/logger');
      const result = await executeSpawnSessionRequest({
        ...createParams(), api: { getOrCreateSession } as never, processEnv,
        options: { ...directTeamOptions, teamCredentialBindings: [...directTeamOptions.teamCredentialBindings,
          { v: 1, slot: { kind: 'provider_model' }, resourceId: 'resource-1', teamId: 'team-1',
            expectedResourceRevision: 3, deliveryMode: 'direct' }],
        },
      });
      expect(result).toMatchObject({ type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED',
        errorMessage: expect.stringContaining('team_credential_model_selection_required') });
      expect(getOrCreateSession).not.toHaveBeenCalled();
      const records = vi.mocked(logger.infoFile).mock.calls.filter(([label, data]) =>
        label === '[DAEMON RUN] Spawn preparation phase' && data && typeof data === 'object'
        && 'phase' in data && data.phase === 'team_credential');
      expect(records).toHaveLength(1);
      expect(records[0]?.[1]).toMatchObject({ operation: 'spawn_session', phase: 'team_credential', outcome: 'refused',
        failurePhase: 'model_selection', code: 'team_credential_model_selection_required' });
      expect(records[0]?.[1]).not.toHaveProperty('options');
    });

    it('returns a typed refusal when a stopped Session resumes with a withdrawn Direct account share', async () => {
      const sessionId = 'stopped-direct-session';
      const { getOrCreateSession, processEnv } = await arrangeCommittedLaunch(['happier.provider.openai'], sessionId);
      const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
      const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
      const { backendTarget, directory } = directTeamOptions;
      const result = await executeSpawnSessionRequest({
        ...createParams(),
        api: { getOrCreateSession } as never,
        processEnv,
        options: { directory, backendTarget, existingSessionId: sessionId, modelSelection: { v: 2, updatedAt: 1, ref: {
          source: 'team_resource', resourceId: 'resource-1', teamId: null, deliveryMode: 'direct',
          agentTargetKey: buildBackendTargetKeyV2(backendTarget), modelId: 'gpt-6-luna', expectedResourceRevision: 3,
        } } },
      });
      expect(result, JSON.stringify(result)).toMatchObject({
        type: 'error', errorDetail: { kind: 'session_creation_team_credential_refused', reason: 'access_removed' },
      });
      expect(getOrCreateSession).not.toHaveBeenCalled();
      expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
    });

    it('commits the Session with its Team binding before launch material is opened, and launches as an attach to it', async () => {
      const { getOrCreateSession, processEnv } = await arrangeCommittedLaunch();
      const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
      const { createSessionAttachFile } = await import('../sessionAttachFile');
      const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
      const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
      const { resolveConnectedServiceAuthForSpawn } = await import('../connectedServices/resolveConnectedServiceAuthForSpawn');
      vi.mocked(resolveConnectedServiceAuthForSpawn).mockResolvedValueOnce({
        env: { OPENAI_API_KEY: 'sk-team-direct' },
        cleanupOnFailure: null,
        cleanupOnExit: null,
        connectedServicesBindings: directTeamOptions.connectedServices,
        qualifiedPurposeBindingSnapshot: null,
      });
      vi.mocked(createSessionAttachFile).mockResolvedValueOnce({
        filePath: '/tmp/happier-home/attach/session-committed.json',
        cleanup: vi.fn(async () => undefined),
      });
      vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
        ok: true,
        cleanupOnFailure: null,
        cleanupOnExit: null,
        expandedEnvironmentVariables: {},
        extraEnvForChild: {},
      });
      vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
        type: 'success',
        sessionId: 'session-committed',
        sessionCreationOutcome: {
          disposition: 'created',
          organizationPlacement: { folderId: null, tagIds: [] },
        },
      });

      const result = await executeSpawnSessionRequest({
        ...createParams(),
        api: { getOrCreateSession } as never,
        options: directTeamOptions,
        processEnv,
      });

      expect(result).toEqual({ type: 'success', sessionId: 'session-committed', sessionCreationOutcome: {
        disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
      } });
      expect(getOrCreateSession).toHaveBeenCalledWith(expect.objectContaining({
        teamCredentialBindings: [teamSlotBinding],
        primaryTeamId: 'team-1',
      }));
      // The Session and its Home-accepted Team binding exist before the
      // daemon opens launch material, which is materialized for that Session.
      expect(getOrCreateSession.mock.invocationCallOrder[0]!)
        .toBeLessThan(vi.mocked(resolveConnectedServiceAuthForSpawn).mock.invocationCallOrder[0]!);
      expect(resolveConnectedServiceAuthForSpawn).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: 'session-committed',
      }));
      expect(createSessionAttachFile).toHaveBeenCalledWith(expect.objectContaining({
        happySessionId: 'session-committed',
      }));
      const route = vi.mocked(routeSpawnModeAndWaitForWebhook).mock.calls[0]![0];
      expect(route).toMatchObject({
        normalizedExistingSessionId: 'session-committed',
        sessionCreationOutcome: { disposition: 'created' },
        trackedSpawnOptions: expect.objectContaining({ teamCredentialBindings: [teamSlotBinding] }),
      });
      expect(route).not.toHaveProperty('initialAccessFilePath');
      expect(route.options).not.toHaveProperty('teamCredentialBindings');
      expect(route.options).not.toHaveProperty('primaryTeamId');
      expect(committedSessionNetwork.setSessionArchivedStateById).not.toHaveBeenCalled();
    });

    it('archives the committed Session when launch material is refused before the runner starts', async () => {
      const { getOrCreateSession, processEnv } = await arrangeCommittedLaunch();
      const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
      const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
      const { resolveConnectedServiceAuthForSpawn } = await import('../connectedServices/resolveConnectedServiceAuthForSpawn');
      vi.mocked(resolveConnectedServiceAuthForSpawn).mockRejectedValueOnce(new Error('direct material preparing'));

      const result = await executeSpawnSessionRequest({
        ...createParams(),
        api: { getOrCreateSession } as never,
        options: directTeamOptions,
        processEnv,
      });

      expect(result).toMatchObject({ type: 'error' });
      expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
      expect(committedSessionNetwork.setSessionArchivedStateById).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: 'session-committed',
        archived: true,
      }));
    });

  });

  it('refuses a start whose connected-service resume target is unreachable, with its typed detail, before the Agent launches', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true, normalizedExistingSessionId: '', effectiveResume: 'vendor-session-1',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
      sessionAttachPayload: null, catalogAgentId: 'codex',
    });
    hoisted.vendorResumeSupport.mockReturnValue(true);
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({ ok: true, directoryCreated: false });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { resolveConnectedServiceAuthForSpawn, ConnectedServiceSpawnResumeUnreachableError } = await import('../connectedServices/resolveConnectedServiceAuthForSpawn');
    const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReturnValue(true);
    vi.mocked(resolveConnectedServiceAuthForSpawn).mockRejectedValueOnce(new ConnectedServiceSpawnResumeUnreachableError({
      agentId: 'codex', vendorResumeId: 'vendor-session-1', cwd: '/tmp/project',
      targetMaterializedRoot: '/tmp/materialized/codex-home', reason: 'no_resumable_session_file',
    }));

    const result = await executeSpawnSessionRequest({ ...createParams(), options: { ...createParams().options,
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' } } } } });

    if (result.type !== 'error') throw new Error(`expected a refusal, got ${result.type}`);
    // Clients that read only the message keep the continuity code and phase.
    expect(result.errorCode).toBe(SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED);
    expect(result.errorMessage).toContain('provider_session_state_unavailable_for_resume');
    expect(result.errorMessage).toContain('continuity');
    expect(isConnectedServiceResumeUnreachableSpawnErrorDetail(result.errorDetail)).toBe(true);
    // The exact shape also proves that no vendor id or local path is disclosed.
    expect(result.errorDetail).toEqual({
      kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.CONNECTED_SERVICE_RESUME_UNREACHABLE,
      continuityErrorCode: 'provider_session_state_unavailable_for_resume',
      failurePhase: 'continuity', agentId: 'codex', reason: 'no_resumable_session_file',
      uxDiagnostic: expect.objectContaining({
        code: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity', agentId: 'codex',
        diagnostics: expect.objectContaining({ reason: 'no_resumable_session_file' }),
      }),
    });
    expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
    expect(resolveSpawnChildEnvironment).not.toHaveBeenCalled();
  });

  it('propagates canonicalized connected-service group bindings into the spawn environment and tracked state', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: null,
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { createSpawnLifecycleCallbacks } = await import('../spawn/createSpawnLifecycleCallbacks');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { resolveConnectedServiceAuthForSpawn } = await import('../connectedServices/resolveConnectedServiceAuthForSpawn');
    const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
    const { buildTrackedSessionRespawnEnvironmentVariables } = await import('../processSupervision/sessionRunnerRespawnDescriptor');
    vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReturnValue(true);
    vi.mocked(resolveConnectedServiceAuthForSpawn).mockResolvedValueOnce({
      env: {},
      cleanupOnFailure: null,
      cleanupOnExit: null,
      connectedServicesBindings: {
        v: 2,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'happier',
            profileId: 'codex4',
          },
        },
      },
      qualifiedPurposeBindingSnapshot: null,
    });
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(buildTrackedSessionRespawnEnvironmentVariables).mockReturnValueOnce({});
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'session-1',
    });

    await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'we-are',
            },
          },
        },
      },
    });

    expect(resolveSpawnChildEnvironment).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({
        connectedServices: {
          v: 2,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'codex4',
            },
          },
        },
      }),
    }));
    expect(createSpawnLifecycleCallbacks).toHaveBeenCalledWith(expect.objectContaining({
      connectedServicesBindingsRaw: {
        v: 2,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'happier',
            profileId: 'codex4',
          },
        },
      },
    }));
    expect(routeSpawnModeAndWaitForWebhook).toHaveBeenCalledWith(expect.objectContaining({
      trackedSpawnOptions: expect.objectContaining({
        connectedServices: {
          v: 2,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'codex4',
            },
          },
        },
      }),
    }));
  });

  it.each([
    { start: 'a Session that starts again', options: {}, reopens: true, skills: { v: 1, forceIncludeSkillIds: ['created-skill'], forceExcludeSkillIds: [] } },
    { start: "another person's Session that their message opens again", options: { existingSessionId: undefined, scopedSessionReopen: {
      sessionId: 'existing-session-1', waitingMessageId: 'waiting', requestedAt: 1, requester: { homeServerIdentityId: 'home',
        attribution: { serverId: 'home', accountId: 'guest', machineId: 'machine-1', installationId: 'installation' } } } }, reopens: true },
    { start: 'the first start of a Session created just before', options: { freshSessionCreation: true }, reopens: undefined },
  ])('tells the running Session whether it came back: $start', async ({ options, reopens, skills }) => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: 'scopedSessionReopen' in options ? '' : 'existing-session-1',
      effectiveResume: '',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
      sessionAttachPayload: { v: 2, encryptionMode: 'plain', ...(skills ? { snapshot: { metadataLayoutVersion: 1,
        metadata: { v: 1 }, metadataVersion: 1, agentState: null, agentStateVersion: 1,
        ownerMetadata: { v: 1, runtime: { skillSelectionV1: skills,
          skillSelectionRestartRequiredV1: { v: 1, appliedSelection: { v: 1, forceIncludeSkillIds: [], forceExcludeSkillIds: [] } } } } } } : {}) },
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({ ok: true, directoryCreated: false });
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { createSessionAttachFile } = await import('../sessionAttachFile');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    vi.mocked(createSessionAttachFile).mockResolvedValueOnce({ filePath: '/tmp/session-attach.json', cleanup: vi.fn(async () => undefined) });
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true, cleanupOnFailure: null, cleanupOnExit: null, expandedEnvironmentVariables: {}, extraEnvForChild: {},
    });
    const tracked: TrackedSession = { startedBy: 'daemon', trackingKey: legacyPidSessionTrackingKey(4124), pid: 4124, happySessionId: 'existing-session-1' };
    const { createSpawnLifecycleCallbacks } = await import('../spawn/createSpawnLifecycleCallbacks');
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockImplementationOnce(async () => {
      vi.mocked(createSpawnLifecycleCallbacks).mock.lastCall![0].onTrackedSessionRegistered?.(tracked);
      return { type: 'success', sessionId: 'existing-session-1' };
    });
    const result = await executeSpawnSessionRequest({
      ...createParams(),
      readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
      options: { ...createParams().options, resume: undefined, existingSessionId: 'existing-session-1', ...options },
    });
    expect(result).toEqual({ type: 'success', sessionId: 'existing-session-1' });
    expect(tracked.reopensSession).toBe(reopens);
    // The selection the new process starts with, not the one its predecessor ran.
    if (skills) expect(tracked.launchedCapabilitySelection?.skills).toMatchObject(skills);
  });

  it('reopens a scoped Session in its bound managed directory', async () => {
    await withTempDir('happier-scoped-managed-reopen-', async activeServerDir => {
      hoisted.activeServerDir = activeServerDir;
      try {
        const sessionId = 'guest-session';
        const sessionCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'guest', creationKey: sessionId });
        const { createManagedSessionDirectories } = await import('@/session/creation/managedSessionDirectories');
        const owner = createManagedSessionDirectories({ activeServerDir });
        const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag });
        await owner.bind({ allocationId: allocation.allocationId, sessionId });
        hoisted.requireCatalogEntry.mockReturnValue({});
        hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
          ok: true, normalizedExistingSessionId: '', effectiveResume: '', catalogAgentId: 'codex',
          effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
        });
        const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
        const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
        const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
        vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
          ok: true, cleanupOnFailure: null, cleanupOnExit: null, expandedEnvironmentVariables: {}, extraEnvForChild: {},
        });
        vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({ type: 'success', sessionId });
        const getOrCreateSession = await serveSessionBirth(sessionId, join(activeServerDir, 'attach.json'));
        const params = createParams();
        const result = await executeSpawnSessionRequest({
          ...params,
          api: { getOrCreateSession } as typeof params.api,
          readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
          options: { ...params.options, sessionId, existingSessionId: undefined, resume: undefined,
            directory: allocation.directory, directoryKind: 'managed', sessionCreationTag,
            approvedNewDirectoryCreation: false,
            scopedSessionReopen: { sessionId, waitingMessageId: 'message', requestedAt: 1,
              requester: { homeServerIdentityId: 'home', attribution: {
                serverId: 'home', accountId: 'guest', machineId: 'machine-1', installationId: 'installation',
              } } },
          },
        });
        expect(result).toEqual({ type: 'success', sessionId });
        expect(vi.mocked(routeSpawnModeAndWaitForWebhook).mock.calls.at(-1)?.[0].directory).toBe(allocation.directory);
        expect(await owner.listRecords()).toMatchObject([{ allocationId: allocation.allocationId, sessionId }]);
      } finally {
        hoisted.activeServerDir = null;
      }
    });
  });

  it('uses a daemon-certified materialization identity repair for existing connected-service spawns', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.vendorResumeSupport.mockReturnValue(true);
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: 'sess-claude-repair',
      effectiveResume: 'claude-vendor-session-1',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'claude',
      },
      sessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      catalogAgentId: 'claude',
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { createSessionAttachFile } = await import('../sessionAttachFile');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { resolveConnectedServiceAuthForSpawn } = await import('../connectedServices/resolveConnectedServiceAuthForSpawn');
    const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
    vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReturnValue(true);
    vi.mocked(createSessionAttachFile).mockResolvedValueOnce({
      filePath: '/tmp/session-attach.json',
      cleanup: vi.fn(),
    });
    vi.mocked(resolveConnectedServiceAuthForSpawn).mockResolvedValueOnce({
      env: {},
      cleanupOnFailure: null,
      cleanupOnExit: null,
      connectedServicesBindings: { v: 2, bindingsByServiceId: {} },
      qualifiedPurposeBindingSnapshot: null,
    });
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'sess-claude-repair',
    });
    const repairedIdentity = {
      v: 1 as const,
      id: 'csm_repaired_claude',
      createdAt: 123,
      source: 'first_spawn',
    };
    const persistAfterMaterialization = vi.fn(async () => undefined);
    const repairMissingConnectedServiceMaterializationIdentityForSpawn = vi.fn(async () => ({
      identity: repairedIdentity,
      persistAfterMaterialization,
    }));

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        directory: '/tmp/project',
        existingSessionId: 'sess-claude-repair',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'claude-subscription': {
              source: 'connected',
              selection: 'profile',
              profileId: 'claude-work',
            },
          },
        },
      },
      repairMissingConnectedServiceMaterializationIdentityForSpawn,
    });

    expect(result).toEqual({
      type: 'success',
      sessionId: 'sess-claude-repair',
    });
    expect(repairMissingConnectedServiceMaterializationIdentityForSpawn).toHaveBeenCalledWith({
      sessionId: 'sess-claude-repair',
      agentId: 'claude',
      connectedServices: {
        v: 2,
        bindingsByServiceId: {
          'happier.agent.claude/claude-subscription': {
            source: 'connected',
            selection: 'profile',
            profileId: 'claude-work',
          },
        },
      },
    });
    expect(resolveConnectedServiceAuthForSpawn).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-claude-repair',
      materializationKey: repairedIdentity.id,
    }));
    expect(resolveSpawnChildEnvironment).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({
        connectedServiceMaterializationIdentityV1: repairedIdentity,
      }),
    }));
    expect(persistAfterMaterialization).toHaveBeenCalledOnce();
  });

  it('returns a structured connected-service ux diagnostic when an existing connected-service spawn has no materialization identity', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.vendorResumeSupport.mockReturnValue(true);
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: 'sess-missing-identity',
      effectiveResume: 'codex-vendor-session-1',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'codex',
      },
      sessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      catalogAgentId: 'codex',
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );
    const providerCleanupOnFailure = vi.fn();
    hoisted.createRuntimeProviderSpawnAuthorizationAttempt.mockResolvedValueOnce({
      ok: true,
      attempt: {
        deployment: { kind: 'external' },
        authorization: {
          ticket: { connectionId: ProviderConnectionIdSchema.parse('pc_gateway') },
          binding: { selection: { model: { id: 'model-a', name: 'Model A' } } },
          support: { authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] } },
          sessionBindingMetadata: {
            v: 1,
            connectionId: ProviderConnectionIdSchema.parse('pc_gateway'),
            contributionKey: 'plugin.gateway/gateway',
            connectionRevision: 1,
            protocol: 'openai-responses',
            materialization: 'engineConfig',
            adapterBindingKey: 'gateway',
            compatibilityFingerprint: 'compatibility-v1',
            bindingSecurityFingerprint: 'security-v1',
            displaySnapshot: {
              providerName: 'Gateway', connectionName: 'Gateway', connectionRole: 'default',
              connectionDisplayNameMode: 'automatic',
            },
          },
        },
        materializeAfterHooks: vi.fn(),
        revalidateBeforeCommit: vi.fn(),
        cleanupOnFailure: providerCleanupOnFailure,
        takeCleanupOnExit: vi.fn(),
      },
    });

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReturnValue(true);
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockClear();

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        directory: '/tmp/project',
        existingSessionId: 'sess-missing-identity',
        machineId: 'machine-a',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        modelSelection: {
          v: 1,
          updatedAt: 1,
          ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'),
            modelId: 'model-a',
          },
        },
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'profile',
              profileId: 'codex-work',
            },
          },
        },
      },
      repairMissingConnectedServiceMaterializationIdentityForSpawn: vi.fn(async () => null),
      resolveProvidersFeatureEnabled: async () => true,
    });

    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceMaterializationIdentityMissing,
    });
    if (result.type !== 'error') throw new Error('expected spawn error');
    expect(isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)).toBe(true);
    if (!isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)) {
      throw new Error('expected connected-service ux diagnostic detail');
    }
    expect(result.errorDetail.uxDiagnostic).toMatchObject({
      code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceMaterializationIdentityMissing,
      failurePhase: 'materialization',
      source: 'spawn_resume',
      agentId: 'codex',
      retryable: false,
      diagnostics: {
        reason: 'missing_identity_and_resume_state',
      },
    });
    expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
    expect(providerCleanupOnFailure).toHaveBeenCalledTimes(1);
  });

  it('returns a structured connected-service ux diagnostic when connected-service materialization is blocked before spawn', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'claude',
      },
      sessionAttachPayload: null,
      catalogAgentId: 'claude',
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { resolveConnectedServiceAuthForSpawn } = await import('../connectedServices/resolveConnectedServiceAuthForSpawn');
    const { shouldResolveConnectedServiceAuthForSpawn } = await import('../connectedServices/shouldResolveConnectedServiceAuthForSpawn');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { ConnectedServiceMaterializationBlockedError } = await import('../connectedServices/materialize/materializeConnectedServicesForSpawn');
    vi.mocked(shouldResolveConnectedServiceAuthForSpawn).mockReturnValue(true);
    vi.mocked(resolveConnectedServiceAuthForSpawn).mockRejectedValueOnce(
      new ConnectedServiceMaterializationBlockedError([{
        code: 'claude_subscription_missing_claude_code_scope',
        providerId: 'claude',
        serviceId: 'claude-subscription',
        severity: 'blocking',
        reason: 'missing_required_scope',
        entryName: 'user:sessions:claude_code',
      }]),
    );

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        directory: '/tmp/project',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'claude-subscription': {
              source: 'connected',
              selection: 'profile',
              profileId: 'claude-work',
            },
          },
        },
      },
    });

    expect(result).toMatchObject({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'connected_service_credential_scope_missing',
    });
    if (result.type !== 'error') throw new Error('expected spawn error');
    expect(isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)).toBe(true);
    if (!isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)) {
      throw new Error('expected connected-service ux diagnostic detail');
    }
    expect(result.errorDetail.uxDiagnostic).toMatchObject({
      code: 'connected_service_credential_scope_missing',
      failurePhase: 'materialization',
      source: 'spawn_resume',
      agentId: 'claude',
      serviceId: 'happier.agent.claude/claude-subscription',
      retryable: false,
      diagnostics: {
        reason: 'missing_required_scope',
        materializationCode: 'claude_subscription_missing_claude_code_scope',
        entryName: 'user:sessions:claude_code',
      },
    });
    expect(routeSpawnModeAndWaitForWebhook).not.toHaveBeenCalled();
  });

  it('tracks connected-service materialization diagnostics on tracked spawn options for downstream switch surfaces', async () => {
    const diagnostics = [{
      code: 'state_sharing_degraded',
      providerId: 'claude',
      serviceId: 'anthropic',
      requestedStateMode: 'shared',
      effectiveStateMode: 'isolated',
      reason: 'provider_state_unavailable',
    }] as const;
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: {
        kind: 'backend',
        sourceKind: 'built_in',
        backendId: 'claude',
      },
      sessionAttachPayload: null,
      catalogAgentId: 'claude',
    });
    hoisted.ensureSessionDirectory.mockImplementationOnce(
      async () => ({ ok: true, directoryCreated: false }),
    );

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
      materializationDiagnostics: diagnostics,
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'session-1',
    });

    const result = await executeSpawnSessionRequest({
      ...createParams(),
      options: {
        directory: '/tmp/project',
        connectedServices: { v: 2, bindingsByServiceId: {} },
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      },
    });

    expect(result).toEqual({
      type: 'success',
      sessionId: 'session-1',
    });
    expect(routeSpawnModeAndWaitForWebhook).toHaveBeenCalledWith(expect.objectContaining({
      trackedSpawnOptions: expect.objectContaining({
        materializationDiagnostics: diagnostics,
      }),
    }));
  });

  it('passes the canonical runtime descriptor to vendor resume support', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({
      id: 'codex',
      vendorResumeSupport: 'experimental',
    });
    hoisted.vendorResumeSupport.mockImplementation((params: VendorResumeSupportParams) => {
      expect(params).toEqual({
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'codex',
          agent: {
            backendMode: 'appServer',
            providerSessionId: 'legacy-thread',
          },
        },
      });
      return (params.runtimeDescriptorV1?.agent as { backendMode?: unknown } | undefined)
        ?.backendMode === 'appServer';
    });

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const baseParams = createParams();

    const result = await executeSpawnSessionRequest({
      ...baseParams,
      options: {
        ...baseParams.options,
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'codex',
          agent: {
            backendMode: 'appServer',
            providerSessionId: 'legacy-thread',
          },
        },
      },
    });

    expect(hoisted.vendorResumeSupport).toHaveBeenCalledWith({
      runtimeDescriptorV1: expect.objectContaining({
        agent: expect.objectContaining({ backendMode: 'appServer' }),
      }),
    });
    expect(result).not.toEqual(
      expect.objectContaining({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.RESUME_NOT_SUPPORTED,
      }),
    );
  });

  it('delegates Codex resume through canonical spawn runtime selection without daemon hooks', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({
      id: 'codex',
      vendorResumeSupport: 'experimental',
    });
    hoisted.vendorResumeSupport.mockImplementation((params: VendorResumeSupportParams) => (
      (params.runtimeDescriptorV1?.agent as { backendMode?: unknown } | undefined)
        ?.backendMode === 'appServer'
    ));

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');

    const baseParams = createParams();
    const result = await executeSpawnSessionRequest({
      ...baseParams,
      options: {
        ...baseParams.options,
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'codex',
          agent: { backendMode: 'appServer' },
        },
      },
    });

    expect(hoisted.vendorResumeSupport).toHaveBeenCalledWith({
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: { backendMode: 'appServer' },
      },
    });
    expect(result).not.toEqual(
      expect.objectContaining({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.RESUME_NOT_SUPPORTED,
      }),
    );
  });

	  it('fails fast for macOS background-service spawns targeting protected home directories', async () => {
	    if (!ORIGINAL_PLATFORM_DESCRIPTOR) {
	      throw new Error('Expected process.platform to be configurable for this test');
	    }
	    Object.defineProperty(process, 'platform', { ...ORIGINAL_PLATFORM_DESCRIPTOR, value: 'darwin' });

    const startupSourceOriginal = process.env.HAPPIER_DAEMON_STARTUP_SOURCE;
    const homeOriginal = process.env.HOME;
    process.env.HAPPIER_DAEMON_STARTUP_SOURCE = 'background-service';
    process.env.HOME = '/Users/tester';

	    try {
	      hoisted.requireCatalogEntry.mockReturnValue({
	        id: 'codex',
	        vendorResumeSupport: 'experimental',
	      });
	      hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
	        ok: true,
	        normalizedExistingSessionId: '',
	        effectiveResume: '',
	        effectiveBackendTargetV2: {
	          kind: 'backend',
	          sourceKind: 'built_in',
	          backendId: 'codex',
	        },
	        sessionAttachPayload: null,
	        catalogAgentId: 'codex',
	      });
	      hoisted.ensureSessionDirectory.mockImplementationOnce(
	        async () => ({ ok: true, directoryCreated: false } as const),
	      );

      const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');

      const result = await executeSpawnSessionRequest({
        ...createParams(),
        options: {
          ...createParams().options,
          directory: '/Users/tester/Documents/project',
          resume: undefined,
        },
      });

      expect(result).toEqual({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: expect.stringContaining('background-service'),
        errorDetail: { kind: 'launch_error', code: 'macos_background_service_directory_unavailable',
          message: expect.stringContaining('background-service') },
      });
      expect(String((result as { errorMessage?: string }).errorMessage ?? '')).toContain('/Users/tester/Documents/project');
    } finally {
      if (startupSourceOriginal === undefined) {
        delete process.env.HAPPIER_DAEMON_STARTUP_SOURCE;
      } else {
        process.env.HAPPIER_DAEMON_STARTUP_SOURCE = startupSourceOriginal;
      }
      if (homeOriginal === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = homeOriginal;
      }
      Object.defineProperty(process, 'platform', ORIGINAL_PLATFORM_DESCRIPTOR);
    }
  });

  it('does not synthesize codex resume compat params when no canonical runtime selection exists', async () => {
    hoisted.requireCatalogEntry.mockReturnValue({
      id: 'codex',
      vendorResumeSupport: 'experimental',
    });
    hoisted.vendorResumeSupport.mockImplementation((params: VendorResumeSupportParams) => {
      expect(params).toEqual({});
      return false;
    });

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');

    const baseParams = createParams();
    const result = await executeSpawnSessionRequest({
      ...baseParams,
      options: {
        ...baseParams.options,
        runtimeDescriptorV1: undefined,
      },
    });

    expect(hoisted.vendorResumeSupport).toHaveBeenCalledWith({});
    expect(result).toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.RESUME_NOT_SUPPORTED,
      errorMessage: "Resume is not supported for agent 'codex' (experimental and not enabled).",
    });
  });

  it('carries configured ACP resume through the composed daemon spawn boundary from the active Account snapshot', async () => {
    const projection = await vi.importActual<typeof import('@/plugins/projection/registry/createResolvedContributionRegistry')>('@/plugins/projection/registry/createResolvedContributionRegistry');
    hoisted.resolveMergedContributionRegistry.mockImplementation(projection.resolveMergedContributionRegistry);
    admittedAgentFixture = await createCustomAcpAdmissionRuntimeFixture();
    const agent = [...admittedAgentFixture.registry.contributes.agentDefinitionsById.values()]
      .find(entry => entry.identity?.pluginId === CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId);
    if (!agent) throw new Error('Expected the admitted Custom ACP contribution');
    hoisted.requireCatalogEntry.mockReturnValue({});
    const configuredTarget = {
      kind: 'agent',
      identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1,
      definitionId: 'review-bot',
    } as const;
    const { projectResolvedAgentBackendTarget } = await import('@/session/creation/resolveSessionCreationAgentTarget');
    await setAccountSnapshot({ settings: {}, acpCatalog: configuredAcpCatalog() });
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: 'parent-session',
      effectiveResume: 'provider-session-1',
      effectiveAgentTarget: configuredTarget,
      effectiveBackendTargetV2: projectResolvedAgentBackendTarget(configuredTarget, agent.id),
      sessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      catalogAgentId: agent.id,
      ownerMetadata: null,
      existingSessionWorkspacePath: null,
    });
    hoisted.ensureSessionDirectory.mockResolvedValueOnce({ ok: true, directoryCreated: false });
    hoisted.acquireAuthoritativePluginRuntimeRegistryLease.mockResolvedValueOnce({
      registry: admittedAgentFixture.registry,
      source: 'active',
      release: vi.fn(async () => undefined),
    });
    const { createSessionAttachFile } = await import('../sessionAttachFile');
    const { resolveSpawnChildEnvironment } = await import('../spawn/resolveSpawnChildEnvironment');
    const { routeSpawnModeAndWaitForWebhook } = await import('../spawn/routeSpawnModeAndWaitForWebhook');
    vi.mocked(createSessionAttachFile).mockResolvedValueOnce({
      filePath: '/tmp/configured-resume-attach.json',
      cleanup: vi.fn(async () => undefined),
    });
    vi.mocked(resolveSpawnChildEnvironment).mockResolvedValueOnce({
      ok: true,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      expandedEnvironmentVariables: {},
      extraEnvForChild: {},
    });
    vi.mocked(routeSpawnModeAndWaitForWebhook).mockResolvedValueOnce({
      type: 'success',
      sessionId: 'configured-resumed-session',
    });

    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const baseParams = createParams();
    const result = await executeSpawnSessionRequest({
      ...baseParams,
      options: {
        ...baseParams.options,
        agentTarget: configuredTarget,
        resume: 'provider-session-1',
        runtimeDescriptorV1: undefined,
      },
    });

    expect(result).toEqual({ type: 'success', sessionId: 'configured-resumed-session' });
    expect(resolveSpawnChildEnvironment).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({
        agentTarget: configuredTarget,
        resume: 'provider-session-1',
      }),
    }));
    expect(hoisted.getVendorResumeSupport).not.toHaveBeenCalled();
  });

  it('admits configured ACP resume only from the caller-provided Account snapshot', async () => {
    const projection = await vi.importActual<typeof import('@/plugins/projection/registry/createResolvedContributionRegistry')>('@/plugins/projection/registry/createResolvedContributionRegistry');
    hoisted.resolveMergedContributionRegistry.mockImplementation(projection.resolveMergedContributionRegistry);
    admittedAgentFixture = await createCustomAcpAdmissionRuntimeFixture();
    const agent = [...admittedAgentFixture.registry.contributes.agentDefinitionsById.values()]
      .find(entry => entry.identity?.pluginId === CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId);
    if (!agent) throw new Error('Expected the admitted Custom ACP contribution');
    const { projectResolvedAgentBackendTarget } = await import('@/session/creation/resolveSessionCreationAgentTarget');
    hoisted.requireCatalogEntry.mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockResolvedValueOnce({
      ok: true,
      normalizedExistingSessionId: 'parent-session',
      effectiveResume: 'provider-session-1',
      effectiveAgentTarget: { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'review-bot' },
      effectiveBackendTargetV2: projectResolvedAgentBackendTarget({ kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'review-bot' }, agent.id),
      sessionAttachPayload: null,
      catalogAgentId: agent.id,
      ownerMetadata: null,
      existingSessionWorkspacePath: null,
    });

    const { prepareExecuteSpawnSessionRequest } = await import('./prepareExecuteSpawnSessionRequest');
    const prepared = await prepareExecuteSpawnSessionRequest({
      request: {
        options: { ...createParams().options, resume: 'provider-session-1', runtimeDescriptorV1: undefined },
        credentials: createParams().credentials,
        accountSettings: {},
        acpCatalogSnapshot: configuredAcpCatalog(),
      },
      validateEnvVarRecordStrict: () => ({ ok: true, env: {} }),
    });

    expect(prepared).toMatchObject({ effectiveResume: 'provider-session-1' });
    expect(prepared).not.toEqual(expect.objectContaining({ errorCode: SPAWN_SESSION_ERROR_CODES.RESUME_NOT_SUPPORTED }));
    expect(hoisted.getVendorResumeSupport).not.toHaveBeenCalled();
  });
});
