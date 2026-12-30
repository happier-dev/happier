import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
  CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1,
  ConnectedAccountCatalogRowMutationV1Schema,
  ConnectedAccountCatalogRowReadResponseV1Schema,
  type ConnectedAccountCatalogRowReadResponseV1,
} from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { vi } from 'vitest';

import {
  AccountSettingsSchema,
  DEFAULT_PROVIDER_SETTINGS_V1,
  FeaturesResponseSchema,
  ProviderConnectionIdSchema,
  ProviderContributionV1Schema,
  ProviderSettingsV1Schema,
  SavedSecretResourceMaterialsResponseV1Schema,
  buildBackendTargetKeyV2,
  sealAccountScopedBlobCiphertext,
  sealEncryptedDataKeyEnvelopeV1,
  sealSavedSecretResourceStoredContentV1,
  type SavedSecretCatalogMaterialStatusV1,
} from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { resolveReleaseRingScopedBasename } from '@/cli/runtime/publicReleaseChannel';
import { writeCredentialsLegacy, type Credentials } from '@/persistence';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createDaemonPluginDevelopmentRootsOwner } from '@/plugins/daemon/developmentRoots';
import { approveSourceInPlacePluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { PLUGIN_MANIFEST_RELATIVE_PATH } from '@/plugins/store/paths';
import { createMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { collectProviderConnectionDnsEvidence } from '@/providers/registry/dnsEvidence';
import { createProviderOperationLifetime } from '@/providers/operationLifetime';
import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { withdrawActiveSavedSecretCatalog, getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createSessionSpawnComposedBoundary } from '@/session/creation/sessionSpawnComposed.testkit';
import { withRealForegroundAdmissionFixture } from './foregroundAdmission.testkit';
import { ProfileRecordV1Schema, sealProfileRecordContentV1, type ProfileRecordV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowsListResponseV1Schema, sealPromptLibraryContentV1 }
  from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { sealProfileTransferContentV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { ProjectManifestV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { refreshActiveProfileCatalog } from '@/settings/profiles/hydrateProfileCatalog';
import { refreshSavedSecretCatalogForOperation } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowReadResponseV1Schema,
  sealProviderConnectionsContentV1, splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { prepareRequesterSessionBootstrap, type RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import { createRequesterSessionRuntimeContext } from '../sessionEncryption/createRequesterSessionRuntimeContext';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { createProviderAccountUsageStore } from '../connectedServices/accountUsage/store';
import type { TrackedSession } from '../types';
import { PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1,
  PluginAccountSettingsReadResponseV1Schema } from '@happier-dev/protocol/plugins/settings/accountSettingsV1';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryReadResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import type { SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

type BaseContext = Parameters<Parameters<typeof withRealForegroundAdmissionFixture>[1]>[0];
type RequestOverrides = NonNullable<Parameters<BaseContext['prepare']>[0]>;
type SettingsOptions = Readonly<{
  version: number;
  defaultPermissionMode?: 'acceptEdits';
  providerSecretValue?: string;
  providerSecretUpdatedAt?: number;
  profileSecretRef?: string;
}>;
type SharedFailure = 'reference_forbidden' | 'reference_deleted' | 'reference_mode_incompatible'
  | 'reference_repair_required' | 'reference_corrupt';
type LinkedDependency = Readonly<{ pluginId: string; directory: string }>;
type FixtureOptions = Readonly<{
  projectManifest?: ProjectManifestV1;
  providersFeatureEnabled?: boolean;
  configFileAgent?: boolean;
  linkedDependencies?: readonly LinkedDependency[];
  additionalProviderConnection?: boolean;
  additionalProviderInitiallyDisabled?: boolean;
  addressOnlyClaude?: boolean;
  agentId?: 'codex' | 'claude' | 'copilot' | 'gemini' | 'pi' | 'fx';
  runtimeOptions?: NonNullable<Parameters<typeof createAuthoredAdmittedPluginRuntimeFixture>[0]>['runtimeOptions'];
  settings?: SettingsOptions;
  /** The Account's saved settings of one plugin, by plugin id. */
  accountPluginSettings?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  sharedSecretRevision?: number;
  profileSecretValue?: string;
  sharedSecretFailure?: SharedFailure;
  sharedSecretHttpStatus?: number;
  providerSecretMode?: 'plain' | 'e2ee';
  requesterCustody?: boolean;
  onSessionBirthCommitted?: () => void;
}>;

const connectionId = ProviderConnectionIdSchema.parse('pc_gateway');
const additionalConnectionId = ProviderConnectionIdSchema.parse('pc_other_gateway');
const contributionKey = 'acme.gateway/gateway';
const sharedReference = 'happier:shared-secret:v1:resource-profile-shared';
const providerSecretReference = 'happier:shared-secret:v1:resource-provider';
const ownProfileSecretReference = 'happier:shared-secret:v1:resource-profile';
const externalAgentPluginId = 'acme.foreground';
const externalAgentId = 'acme.foreground/fixture';

function providerPlugin(agentTargetKey: string, claude: boolean) {
  const protocol = claude ? 'anthropic' : 'openai-responses';
  const definition = ProviderContributionV1Schema.parse({
    v: 1, id: 'gateway', name: 'Gateway', kind: 'cloud',
    // Numeric public identity exercises the actual OS DNS adapter without an
    // external resolver or a provider network request during launch admission.
    endpointTemplates: [{ id: 'responses', protocol, baseUrl: 'https://1.1.1.1/v1',
      capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported' } }],
    credential: { kind: 'apiKey', required: !claude, transports: [{ id: 'bearer', protocols: [protocol], uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } }] },
    catalog: { source: 'static', manualModelPolicy: 'allowed', staticModels: [
      { id: 'model-a', name: 'Model A', capabilities: { toolRoundTrips: 'supported' } },
      { id: 'model-b', name: 'Model B', capabilities: { toolRoundTrips: 'supported' } },
    ] },
    compatibilityOverrides: [{ agentTargetKey, protocol, status: 'verified', reason: 'Physical foreground fixture',
      evidence: { sourceUrls: ['https://example.test/provider'], verifiedAt: '2026-07-10', testIds: ['foreground-admission'] } }],
  });
  return { manifest: createPluginManifestV2Fixture({ id: 'acme.gateway', contributes: { providers: [definition] } }),
    files: { 'daemon.mjs': 'export function activate() {}' } };
}

function configFileAgentPlugin(linkedDependencies: readonly LinkedDependency[]) {
  return {
    manifest: createPluginManifestV2Fixture({ id: externalAgentPluginId,
      ...(linkedDependencies.length ? { hostAccess: { required: [{
        id: 'runner-tools', capability: 'process', reason: 'Retain the Agent tools',
        scope: { executables: linkedDependencies.map(({ pluginId }) => ({
          kind: 'managedDependency', id: { pluginId, localId: 'tool' },
        })) },
      }] } } : {}),
      contributes: { agents: [{
      id: 'fixture', title: 'Config-file foreground Agent', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
      providerRequirements: {
        acceptsProtocols: ['openai-responses'], required: { streaming: true, toolRoundTrips: true },
        credentialSupport: { supportsNoAuth: true, apiKeyTransports: [{ protocol: 'openai-responses',
          destination: { kind: 'httpHeader', names: 'anyValidated', formats: ['raw', 'bearer'] } }] },
        authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: ['PROVIDER_KEY'] },
        materialization: 'configFile', applyPolicy: 'restart_session', supportsFreeformModelIds: true,
      },
    }] } }),
    files: {
      'runtime.mjs': `export async function createRuntime() { return { sessions: { open: async () => ({
        send: async () => ({status:'admitted'}), watch: () => ({dispose(){}}), dispose(){}
      }) } }; }`,
      'daemon.mjs': `import {createRuntime} from './runtime.mjs';
        const providerBinding = {v:1, adapterVersion:1,
          prepare: () => ({v:1, materialization:'configFile', adapterBindingKey:'gateway'}),
          materialize: async ({credential,binding}) => ({v:1,kind:'configFile',
            env:[{name:'PROVIDER_KEY',value:credential.kind==='apiKey'?credential.value:null,source:'provider'}],
            files:[{relativePath:'provider.json',utf8:JSON.stringify({endpoint:binding.endpoint.normalizedUrl})}]})};
        export function activate(api) { api.agents.register('fixture',createRuntime,{providerBinding,
          sessionRunnerFactory:{module:'./runtime.mjs',export:'createRuntime',runtimeApiVersion:1}}); }`,
    },
  };
}

function sharedMaterial(options: FixtureOptions, settings: SettingsOptions, accountSecret: Uint8Array) {
  const statuses: Readonly<Record<Exclude<SharedFailure, 'reference_corrupt'>, SavedSecretCatalogMaterialStatusV1>> = {
    reference_forbidden: 'access_removed', reference_deleted: 'deleted',
    reference_mode_incompatible: 'recipient_mode_unsupported', reference_repair_required: 'update_required',
  };
  const status = options.sharedSecretFailure && options.sharedSecretFailure !== 'reference_corrupt'
    ? statuses[options.sharedSecretFailure] : 'ready';
  const providerSecretMode = options.providerSecretMode ?? 'plain';
  const resourceDataKey = new Uint8Array(32).fill(11);
  const recipientEnvelope = providerSecretMode === 'e2ee' ? {
    encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'saved-secret',
      suite: 'legacy',
      dataKey: resourceDataKey,
      recipientPublicKey: tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey({ type: 'legacy', secret: accountSecret })).publicKey,
      randomBytes: length => new Uint8Array(length).fill(13),
    })).toString('base64'),
    recipientContentPublicKeyFingerprint: createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret: accountSecret },
    }).contentPublicKeyFingerprint,
  } : null;
  const providerContent = { v: 1 as const, name: 'Provider secret', kind: 'apiKey' as const,
    value: settings.providerSecretValue ?? 'provider-plaintext' };
  return SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
    resourceId: 'resource-profile-shared', encryptionMode: 'plain', recipientEnvelope: null,
    entry: { ref: sharedReference, source: 'shared_resource', relationship: 'recipient', name: 'Shared Profile secret',
      kind: 'apiKey', ownerAccountId: 'owner-account', revision: options.sharedSecretRevision ?? 4, materialStatus: status,
      capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
    storedContent: status === 'ready' ? sealSavedSecretResourceStoredContentV1({
      resourceId: 'resource-profile-shared',
      mode: 'plain', content: { v: 1,
        name: options.sharedSecretFailure === 'reference_corrupt' ? 'Mismatched projected name' : 'Shared Profile secret',
        kind: 'apiKey', value: 'shared-profile-plaintext' },
    }) : null,
  }, {
    resourceId: 'resource-profile', encryptionMode: 'plain', recipientEnvelope: null,
    entry: { ref: ownProfileSecretReference, source: 'shared_resource', relationship: 'recipient', name: 'Profile secret',
      kind: 'apiKey', ownerAccountId: 'owner-account', revision: 1, materialStatus: 'ready',
      capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-profile', mode: 'plain', content: { v: 1,
      name: 'Profile secret', kind: 'apiKey', value: options.profileSecretValue ?? 'profile-plaintext' } }),
  }, {
    resourceId: 'resource-provider', encryptionMode: providerSecretMode, recipientEnvelope,
    entry: { ref: providerSecretReference, source: 'shared_resource', relationship: 'recipient', name: 'Provider secret',
      kind: 'apiKey', ownerAccountId: 'owner-account', revision: settings.providerSecretUpdatedAt ?? 1, materialStatus: 'ready',
      capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
    storedContent: providerSecretMode === 'e2ee'
      ? sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-provider', mode: 'e2ee', resourceDataKey,
        randomBytes: length => new Uint8Array(length).fill(12), content: providerContent })
      : sealSavedSecretResourceStoredContentV1({ resourceId: 'resource-provider', mode: 'plain', content: providerContent }),
  }] });
}

type ProviderContext = BaseContext & Readonly<{
  connectionId: typeof connectionId;
  additionalConnectionId: typeof additionalConnectionId;
  contributionKey: string;
  sharedReference: string;
  ownProfileSecretReference: string;
  agentId: string;
  agentPluginId: string;
  agentTargetKey: string;
  scopeKey: string;
  publishOtherProviderEnabled(enabled: boolean): void;
  readProviderCatalogRequests(): number;
  publishSettings(options: SettingsOptions): Promise<void>;
  publishProfileRecord(record: ProfileRecordV1, revision: number): void;
  publishSharedSecretFailure(failure: SharedFailure): void;
  bootstrapFiles(): Promise<readonly string[]>;
  sessionBirths: Readonly<ReturnType<typeof createSessionSpawnComposedBoundary>['births']>;
}>;

/** Physical plugins plus actual settings/secret codecs; only Home HTTP is replaced. */
async function registerLinkedDependencyFixtures(home: string, dependencies: readonly LinkedDependency[]) {
  const sources = new Map<string, ReturnType<typeof createPluginManifestV2Fixture>>();
  const roots = createDaemonPluginDevelopmentRootsOwner({
    happyHomeDir: home,
    async submitObservation({ request }) {
      const manifest = sources.get(request.projectRoot);
      if (!manifest || typeof manifest.id !== 'string') throw new Error('Unexpected dependency source observation');
      await approveSourceInPlacePluginFixture({
        happyHomeDir: home, pluginRoot: request.projectRoot,
        manifestPath: join(request.projectRoot, PLUGIN_MANIFEST_RELATIVE_PATH), manifest,
      });
      return { kind: 'committed', pluginId: manifest.id };
    },
  });
  try {
    for (const { pluginId, directory } of dependencies) {
      const root = join(home, directory);
      const manifest = createPluginManifestV2Fixture({
        id: pluginId, entrypoints: { daemon: './daemon.mjs', development: './daemon.mjs' },
        contributes: { managedDependencies: [{
          id: 'tool', title: 'Linked tool', executable: 'tool',
          sources: [{ kind: 'system', executableNames: ['tool'] }],
        }] },
      });
      const manifestPath = join(root, PLUGIN_MANIFEST_RELATIVE_PATH);
      await mkdir(dirname(manifestPath), { recursive: true });
      await writeFile(manifestPath, JSON.stringify(manifest));
      await writeFile(join(root, 'package.json'), JSON.stringify({ name: pluginId, version: '1.0.0' }));
      await writeFile(join(root, 'daemon.mjs'), 'export function activate() {}');
      sources.set(await realpath(root), manifest);
      const registration = await roots.control({ kind: 'registerExplicit', rootPath: root });
      if (registration.kind !== 'status') throw new Error(JSON.stringify(registration));
    }
    return roots;
  } catch (error) {
    await roots.stop();
    throw error;
  }
}

export async function withForegroundProviderFixture<T>(options: FixtureOptions, run: (context: ProviderContext) => Promise<T>): Promise<T> {
  const agentId = options.configFileAgent ? externalAgentId : options.agentId ?? 'codex';
  const agentPluginId = options.configFileAgent ? externalAgentPluginId : `happier.agent.${agentId}`;
  const agentTargetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: agentId });
  const linkedDependencies = options.linkedDependencies ?? [];
  const plugins = [providerPlugin(agentTargetKey, agentId === 'claude'), ...(options.configFileAgent ? [configFileAgentPlugin(linkedDependencies)] : [])];
  return await withRealForegroundAdmissionFixture({
    async createRuntime({ home, controller }) {
      const developmentRoots = linkedDependencies.length ? await registerLinkedDependencyFixtures(home, linkedDependencies) : undefined;
      try {
        return await createAuthoredAdmittedPluginRuntimeFixture({
          plugins, happyHomeDir: home, controller, coldStart: true, runtimeOptions: options.runtimeOptions, developmentRoots,
          async resolveContributes(happyHomeDir) {
            const builtIn = options.configFileAgent ? { agents: [] } : resolveBuiltInContributions();
            const external = await resolvePluginContributes({
              happyHomeDir, existingAgentIds: new Set(builtIn.agents.map(agent => agent.id)),
            });
            return createMergedContributionRegistry(external, builtIn);
          },
        });
      } catch (error) {
        await developmentRoots?.stop();
        throw error;
      }
    },
  }, async (base) => {
    const app = fastify();
    let restoreAxios: (() => void) | null = null;
    let requester: RequesterSessionRuntimeContext | null = null;
    let requesterBootstrap: Awaited<ReturnType<typeof prepareRequesterSessionBootstrap>> = null;
    let requesterHost: Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>> | null = null;
    let requesterChannel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>> | null = null;
    const originalFetch = globalThis.fetch;
    const accountSecret = new Uint8Array(32).fill(5);
    const credentials: Credentials = { token: options.requesterCustody
      ? `e30.${Buffer.from(JSON.stringify({ sub: 'foreground-account' })).toString('base64url')}.fixture`
      : 'foreground-account-token', encryption: { type: 'legacy', secret: accountSecret } };
    const material = { type: 'legacy' as const, secret: accountSecret };
    const sessionBoundary = options.onSessionBirthCommitted ? createSessionSpawnComposedBoundary({
      credentials, accountId: 'foreground-account', machineId: 'machine-1', serverId: configuration.activeServerId,
    }) : undefined;
    if (sessionBoundary) {
      app.addHook('onSend', async (request, reply, payload) => {
        if (request.method === 'POST' && request.url === '/v1/sessions' && reply.statusCode === 200
          && sessionBoundary.births.length > 0) {
          options.onSessionBirthCommitted?.();
        }
        return payload;
      });
      sessionBoundary.installRoutes(app);
    }
    const initialProfile = ProfileRecordV1Schema.parse({ v: 1, id: 'profile-1', enabled: true,
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'profile-1', name: 'Profile', createdAt: 1, updatedAt: 1,
        envVarRequirements: [{ name: 'PROFILE_SECRET', kind: 'secret', required: true }] } },
      promptStack: [], secretBindings: { PROFILE_SECRET: options.settings?.profileSecretRef ?? ownProfileSecretReference },
    });
    let profileRow: Readonly<{ id: string; revision: number; content: ReturnType<typeof sealProfileRecordContentV1> }> | null = {
      id: initialProfile.id, revision: 1, content: sealProfileRecordContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), mode: 'e2ee', material, record: initialProfile }),
    };
    const transfer = () => profileRow ? { status: 'present' as const, revision: 1, content: sealProfileTransferContentV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      mode: 'e2ee', material, record: { v: 1, phase: 'active', sourceSettingsVersion: 1,
        migratedLogicalRevision: 1, inventory: [] },
    }) } : { status: 'absent' as const };
    let profileTransfer = transfer();
    let publishedSettings = options.settings ?? { version: 1 };
    let providerRow = ProviderConnectionsRowReadResponseV1Schema.parse({ status: 'absent' });
    let settingsResponse: Readonly<{ version: number; content: Readonly<{ t: 'encrypted'; c: string }> }> | null = null;
    const features = FeaturesResponseSchema.parse({ features: {
      providers: { enabled: options.providersFeatureEnabled ?? true }, teams: { enabled: true },
    }, capabilities: {} });
    app.get('/v1/features', async () => features);
    app.get('/v1/features/authenticated', async () => features);
    app.get('/v2/account/settings', async () => settingsResponse);
    app.get(`${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`, async () => AuthoringMemoryReadResponseV1Schema.parse({ status: 'absent' }));
    app.get<{ Params: { pluginId: string } }>('/v1/account/plugin-settings/:pluginId', async request => {
      const values = options.accountPluginSettings?.[request.params.pluginId];
      return PluginAccountSettingsReadResponseV1Schema.parse(values ? { status: 'present', revision: 1, content: {
        t: 'encrypted', c: sealAccountScopedBlobCiphertext({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          kind: PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1, material, payload: { v: 1, values },
          randomBytes: length => new Uint8Array(length).fill(9) }),
      } } : { status: 'absent' });
    });
    app.get(PROMPT_LIBRARY_ROWS_ROUTE_V1, async () => PromptLibraryRowsListResponseV1Schema.parse({
      status: 'listed', rows: [{ key: 'role-overrides', revision: 1, content: sealPromptLibraryContentV1({
        mode: 'e2ee', material, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        record: { key: 'role-overrides', value: { v: 1, overrides: {} } },
      }) }],
    }));
    app.get('/v1/artifacts', async (request) => artifactListResponse(request.url, []));
    app.get('/v1/account/encryption', async () => ({ mode: 'e2ee', updatedAt: 0 }));
    app.get('/v1/account/profile', async () => ({ id: 'foreground-account' }));
    const purposeRowsRoute = `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`;
    let purposeRow: ConnectedAccountCatalogRowReadResponseV1 = { status: 'absent' };
    app.get(purposeRowsRoute, async () => purposeRow);
    if (sessionBoundary) {
      // A released fork with no retained service selection can initialize the
      // Purpose row through the real Account catalog owner before it reaches birth.
      app.post(purposeRowsRoute, async (request, reply) => {
        if (request.headers.authorization !== `Bearer ${credentials.token}`) {
          return reply.code(403).send({ error: 'access_denied' });
        }
        const startup = ConnectedAccountCatalogRowMutationV1Schema.parse(request.body);
        const revision = purposeRow.status === 'present' ? purposeRow.revision : -1;
        if (revision !== -1 || startup.expectedRevision !== 'absent') {
          return reply.code(409).send({ status: 'conflict', revision });
        }
        if (startup.sourceSettingsVersion !== settingsResponse?.version) {
          return reply.code(409).send({ status: 'settings-conflict', revision: settingsResponse?.version ?? 0 });
        }
        purposeRow = ConnectedAccountCatalogRowReadResponseV1Schema.parse({
          status: 'present', revision: 1, content: startup.content,
        });
        return { status: 'updated', revision: 1, cursor: 1 };
      });
    }
    app.get('/v1/account/entity-rows/connected-accounts/configurations', async () => ({ status: 'absent' }));
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'e2ee', version: 1, updatedAt: 0,
      signingKeyFingerprint: null, contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint),
    }));
    let projectRows: unknown[] = [];
    if (options.projectManifest) {
      await mkdir(join(base.directory, '.happier'), { recursive: true });
      await writeFile(join(base.directory, '.happier', 'project.json'), JSON.stringify(options.projectManifest));
      const key = { kind: 'workspace-ref' as const, serverId: configuration.activeServerId, id: 'foreground-workspace' };
      const cipher = createProjectAccountRowCipherV1({ mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material,
        randomBytes: length => new Uint8Array(length).fill(7) });
      projectRows = [{ key,
        revision: 0, content: cipher.seal({ key, value: { id: key.id, serverId: key.serverId,
          machineId: 'machine-1', rootPath: base.directory, projectKey: 'foreground-project', createdAtMs: 1 } }),
      }];
    }
    // Project setup reads the exact workspace-ref key (/read) or a kind-scoped selection (/list).
    for (const route of ['list', 'read']) app.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/${route}`, async request =>
      projectAccountRowsReadHttpResponse(projectRows, request.url, request.body).data);
    app.get('/v1/machines/machine-1', async () => ({ machine: MachinePublishedRowV1Schema.parse({
      id: 'machine-1', storageMode: 'e2ee', metadata: null, metadataVersion: 0,
      daemonState: null, daemonStateVersion: 0, dataEncryptionKey: null,
    }) }));
    app.get('/v1/account/entity-rows/profiles/reference-guard', async () => ({ status: 'ready', revision: profileRow?.revision ?? 'absent' }));
    app.get('/v1/account/entity-rows/profiles/transfer', async () => profileTransfer);
    app.get('/v1/account/entity-rows/profiles', async () => ({ status: 'listed', rows: profileRow ? [profileRow] : [],
      nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: profileRow?.revision ?? 'absent', transferControl: profileTransfer }));
    let providerCatalogRequests = 0;
    app.get(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, async (request, reply) => {
      if (request.headers.authorization !== `Bearer ${credentials.token}`) return reply.code(403).send({ error: 'access_denied' });
      providerCatalogRequests += 1;
      return providerRow;
    });
    let sharedSecretFailure = options.sharedSecretFailure;
    app.get('/v1/account/saved-secrets/resources/materials', async (_request, reply) => {
      if (options.sharedSecretHttpStatus) return reply.code(options.sharedSecretHttpStatus).send({ error: 'access_removed' });
      return sharedMaterial({ ...options, sharedSecretFailure }, publishedSettings, accountSecret);
    });
    try {
      await app.ready();
      const origin = new URL(configuration.serverUrl).origin;
      restoreAxios = installAxiosFastifyAdapter({ app, origin });
      // Real feature parsing and Saved Secret admission consume these HTTP
      // bytes through the canonical transport boundaries, never an internal stub.
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin !== origin) throw new Error(`Unexpected foreground Home origin: ${url.origin}`);
        const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}`,
          headers: Object.fromEntries(new Headers(init?.headers).entries()) });
        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
      });
      await writeCredentialsLegacy({ token: credentials.token, secret: accountSecret });
      const addressOnlyTemplate = options.addressOnlyClaude ? normalizeCustomProviderTemplateV1({
        name: 'Gateway', protocol: 'anthropic', baseUrl: 'https://1.1.1.1/v1', catalog: 'manual',
      }) : null;
      const initialProviderSettings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
        ...(addressOnlyTemplate ? { manualModelsByConnectionId: { [connectionId]: [{ id: 'model-a', addedAt: 1 }] } } : {}),
        connections: [{
        v: 1, id: connectionId,
        source: addressOnlyTemplate ? { kind: 'custom', template: addressOnlyTemplate } : { kind: 'contribution', contributionKey },
        role: addressOnlyTemplate ? 'named' : 'default', displayName: 'Gateway',
        displayNameMode: addressOnlyTemplate ? 'custom' : 'automatic', revision: 1, createdAt: 1, updatedAt: 1,
      }, ...(options.additionalProviderConnection ? [{
        v: 1, id: additionalConnectionId, source: { kind: 'contribution', contributionKey }, role: 'named',
        displayName: 'Other Gateway', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
      }] : [])] });
      const providersByContributionKey = base.runtime.registry.contributes.providersByContributionKey;
      if (!providersByContributionKey) throw new Error('Actual admitted Provider registry is unavailable');
      const registry = { providersByContributionKey };
      const accountGrants = await Promise.all(initialProviderSettings.connections.map(async ({ id }) => {
        const dnsEvidenceByEndpointUrl = await collectProviderConnectionDnsEvidence({ connectionId: id, machineId: 'machine-1',
          providerSettings: initialProviderSettings, registry, lifetime: createProviderOperationLifetime({}),
        });
        const resolved = resolveProviderConnectionForMachine({ connectionId: id, machineId: 'machine-1',
          providerSettings: initialProviderSettings, registry, dnsEvidenceByEndpointUrl });
        if (resolved.status !== 'resolved') throw new Error('Physical Provider connection did not resolve');
        return { v: 1, connectionId: id, connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 };
      }));
      const providerSettings = ProviderSettingsV1Schema.parse({ ...initialProviderSettings,
        accountGrants,
        secretBindingsByConnectionId: options.agentId === 'claude' ? {} : Object.fromEntries(accountGrants.map(({ connectionId }) =>
          [connectionId, { account: { apiKey: providerSecretReference } }])),
      });
      const publishOtherProviderEnabled = (enabled: boolean) => {
        providerRow = ProviderConnectionsRowReadResponseV1Schema.parse({
          status: 'present',
          revision: providerRow.status === 'present' ? providerRow.revision + 1 : 1,
          content: sealProviderConnectionsContentV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            mode: 'e2ee',
            material,
            catalog: splitProviderSettingsV1({
              ...providerSettings,
              accountGrants: providerSettings.accountGrants.filter(grant => grant.connectionId !== additionalConnectionId || enabled),
            }).catalog,
          }),
        });
      };
      publishOtherProviderEnabled(!options.additionalProviderInitiallyDisabled);
      let scopeKey = '';
      let currentVersion = options.settings?.version ?? 1;
      const publishSettings = async (params: SettingsOptions) => {
        publishedSettings = params;
        const settings = AccountSettingsSchema.parse({
          sessionDefaultPermissionModeByTargetKey: params.defaultPermissionMode
            ? { [agentTargetKey]: params.defaultPermissionMode } : undefined,
        });
        settingsResponse = { version: params.version, content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
          material: { type: 'legacy', secret: accountSecret }, payload: settings, randomBytes: (length) => new Uint8Array(length).fill(9) }) } };
        const snapshot = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false,
          minSettingsVersion: params.version });
        if (!snapshot.scopeKey) throw new Error('Canonical Account scope unavailable');
        scopeKey = snapshot.scopeKey;
        currentVersion = params.version;
        const profileCatalog = await refreshActiveProfileCatalog({ credentials });
        if (profileCatalog.status !== 'ready' || profileCatalog.source !== 'destination') {
          throw new Error(`Foreground fixture Profile catalog is unavailable: ${profileCatalog.status}`);
        }
        if (params.providerSecretValue !== undefined || params.providerSecretUpdatedAt !== undefined) {
          await refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
            references: [{ ref: providerSecretReference }] });
        }
      };
      resetInMemoryAccountSettingsContextForTests();
      await publishSettings(options.settings ?? { version: 1 });
      if (options.requesterCustody) {
        requesterChannel = await createRequesterCurrentnessSocketHarness();
        requesterBootstrap = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials,
          attribution: { serverId: configuration.activeServerId, accountId: 'foreground-account',
            machineId: 'machine-1', installationId: 'fixture-installation' },
          boundary: { serverId: configuration.activeServerId, serverHttpBaseUrl: origin, happyHomeDir: base.home },
          preparedSessionId: 'session-1', boundSessionId: 'session-1',
          verifyMachineAdmissionCurrent: async () => true,
        });
        if (!requesterBootstrap) throw new Error('Requester Provider fixture bootstrap unavailable');
        const registry = new ConnectedServiceRuntimeRegistry();
        const trackedSessions = new Map<SessionTrackingKey, TrackedSession>();
        requesterHost = await createRequesterSessionControlRuntimeFixture({
          happyHomeDir: base.home, activeServerDir: configuration.activeServerDir,
          serverId: configuration.activeServerId, serverHttpBaseUrl: origin, machineId: 'machine-1',
          custodianAccountId: 'foreground-account', credentials,
          connectedServicesMaterializationBaseDir: join(base.home, 'connected-services'),
          registry, trackedSessions, getRequester: () => requester,
          resolveQualifiedConnectedAccountV4Support: () => 'indeterminate',
        });
        requester = await createRequesterSessionRuntimeContext({ bootstrap: requesterBootstrap.admitted,
          providerAccountUsageStore: createProviderAccountUsageStore(), activeServerDir: configuration.activeServerDir,
          connectedServicesMaterializationBaseDir: join(base.home, 'connected-services'),
          resolveQualifiedConnectedAccountV4Support: () => 'indeterminate',
          coordinatorInput: { machineId: 'machine-1', machineIdProvider: () => 'machine-1', runtimeId: 'fixture',
            happyHomeDir: base.home, logger: { debug: () => {}, info: () => {}, warn: () => {} },
            processEnv: { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' },
            trackedSessionsByKey: trackedSessions, connectedServiceRuntimeRegistry: registry,
            connectedServiceAuthGroupPreTurnSwitchCoordinator: requesterHost.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator },
        });
        if (!requester) throw new Error('Requester Provider fixture runtime unavailable');
        const privateSnapshot = requester.readAccountSettingsSnapshot();
        if (privateSnapshot.settings !== getActiveAccountSettingsSnapshot()?.settings) {
          throw new Error('Requester fixture did not reuse the ambient Settings projection');
        }
        await refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
          operationContext: requester.bootstrap.savedSecretOperationContext,
          references: [{ ref: providerSecretReference }] });
        if (requester.readAccountSettingsSnapshot().savedSecretCatalogState !== 'ready') {
          throw new Error('Requester fixture private Saved Secret admission did not succeed');
        }
        if (!withdrawActiveSavedSecretCatalog({ scopeKey,
          lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken() })) {
          throw new Error('Requester fixture ambient Saved Secret catalog did not withdraw');
        }
        if (getActiveAccountSettingsSnapshot()?.savedSecretCatalogState !== 'temporarily_unavailable') {
          throw new Error('Requester fixture ambient Saved Secret catalog was not withdrawn');
        }
      }
      const request = (overrides: RequestOverrides = {}) => {
        const profileId = Object.hasOwn(overrides, 'profileId') ? overrides.profileId : 'profile-1';
        return base.request({
          agentId, backendTarget: options.configFileAgent ? { kind: 'backend', backendId: agentId }
            : { kind: 'backend', backendId: agentId, sourceKind: 'built_in' },
          profileId, accountSettingsScopeKey: scopeKey, accountSettingsVersion: currentVersion,
          profileRecordRevision: profileId === undefined ? undefined : profileRow?.revision,
          selection: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: connectionId, modelId: 'model-a' } },
          ...overrides,
        });
      };
      return await run({ ...base, connectionId, additionalConnectionId, contributionKey, sharedReference, ownProfileSecretReference, agentId, agentPluginId, agentTargetKey,
        get scopeKey() { return scopeKey; }, request, publishSettings, publishOtherProviderEnabled,
        readProviderCatalogRequests: () => providerCatalogRequests,
        publishProfileRecord(record, revision) {
          profileRow = { id: record.id, revision, content: sealProfileRecordContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), mode: 'e2ee', material, record }) };
          if (profileTransfer.status === 'absent') profileTransfer = transfer();
        },
        prepare: (overrides = {}, dependencies = {}) => base.prepare(request(overrides), {
          connectedServicesMaterializationBaseDir: join(base.home, 'connected-services'),
          ...(requester ? { requesterSessionBootstrap: requester.bootstrap, requesterSessionRuntimeContext: requester,
            subscribeAccountSettingsSnapshot: requester.subscribeAccountSettingsSnapshot } : {}),
          ...dependencies,
        }),
        publishSharedSecretFailure(failure) { sharedSecretFailure = failure; },
        sessionBirths: sessionBoundary?.births ?? [],
        async bootstrapFiles() {
          const directory = join(base.home, 'tmp', resolveReleaseRingScopedBasename('foreground-agent-runtime-bootstraps', configuration.publicReleaseRing));
          try { return await readdir(directory); }
          catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []; throw error; }
        },
      });
    } finally {
      await requester?.dispose();
      await requesterBootstrap?.admitted.dispose();
      await requesterHost?.dispose();
      await requesterChannel?.close();
      withdrawActiveProjectAccountRowsSnapshot();
      restoreAxios?.();
      vi.stubGlobal('fetch', originalFetch);
      resetInMemoryAccountSettingsContextForTests();
      await sessionBoundary?.close();
      await app.close();
    }
  });
}
