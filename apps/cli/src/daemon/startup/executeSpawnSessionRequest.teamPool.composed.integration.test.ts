import { plainShareAdmission } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { setSessionModel } from '@/session/services/setSessionModel';
import { createSessionLiveWorkProducer } from '@/daemon/lifecycle/sessionLiveWorkProducer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi, type TestContext } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { io } from 'socket.io-client';
import { AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, deriveSessionCreationTagV1,
  ProviderSettingsV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { AccountProfileResponseSchema } from '@happier-dev/protocol/account/profile';
import { AgentModelsProbeObservationSchema } from '@happier-dev/protocol/capabilities';
import { qualifiedConnectedAccountPreferenceServiceKey } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import { DaemonProviderModelProjectionRequestV1Schema, DaemonProviderTeamCredentialBrokerEligibilityRequestV1Schema } from '@happier-dev/protocol/rpc/providers';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { createSharedGatewayRegistryTestkit } from '@/plugins/runtime/sharedGatewayRegistry.testkit';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { readLeasedAgentProviderRequirements } from '@/plugins/runtime/providerBindings/adapter';
import { projectAgentProviderBrokerApplications } from '@/providers/broker/applicationProjection';
import type { DaemonMachineIrohRuntime } from '@/daemon/peer/iroh/daemonMachineIrohRuntime';
import { openDaemonSessionTeamCredentialProviderBinding } from '@/daemon/providers/sessionTeamCredentialProviderBindingComposition';
import { PROVIDER_BROKER_PRIVATE_CLOSE_PATH, PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH, PROVIDER_BROKER_ENDPOINT_PATH_HEADER } from '@/providers/broker/providerBrokerPrivateProtocol';
import { getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { configuration, reloadConfiguration } from '@/configuration';
import { ApiClient } from '@/api/api';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { registerMachineAgentInstallJobRpcHandlers } from '@/api/machine/rpcHandlers.agentInstallJobs';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerMap } from '@/api/rpc/types';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createSpawnNewSessionLifecycleActionHandler } from '@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { createMachineSessionDirectTargetTransport } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';
import { registerPrivateSpawnSessionRpcHandlers } from '@/rpc/handlers/sessionLifecycle';
import { registerSessionCreationTargetPreparationRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import { readSessionTeamCredentialResourceCatalog } from '@/session/services/sessionTeamCredentialLaunch';
import { createNativeSessionClientTestPort } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { createCurrentSessionPresentationHost } from '@/session/presentation/currentSessionPresentationService';
import { SessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import { resolveHostSessionRuntimeFactoryResult } from '@/agent/runtime/session/loop/factoryResult';
import { createPersonalSessionModelSelection, createSessionActiveModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { createSessionRuntimeModelsPublisher } from '@/agent/runtime/controls/sessionRuntimeModelsPublisher';
import type { HostSessionRuntimeHookRuntime } from '@/agent/runtime/session/loop/runHostSessionRuntime';
import { archiveSessionOnceInactive } from '@/session/services/archiveSessionOnceInactive';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { createSpawnHappyCliEnvScope, withTempHappyCliEntrypoint } from '@/testkit/process/spawnHappyCliHarness';
import { logger } from '@/ui/logger';
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1, ProviderBrokerOpenRequestV1Schema, ProviderBrokerOpenResponseV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { executeSpawnSessionRequest } from './executeSpawnSessionRequest';
import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { buildMachineResumeRequest } from '@/session/services/requestInactiveSessionResume';
import { PRIVATE_SPAWN_SESSION_RPC_METHODS, SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { partitionProviderSessionArgs } from '@/cli/providerSessionArgPartition';
import { buildPluginHostSessionRuntimeOptions, buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { createOnChildExited } from '../sessions/onChildExited';
import { createStopSession } from '../sessions/stopSession';
import { SessionAttachPayloadV2Schema } from '@/agent/runtime/sessionAttachPayload';
import { projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
// This composition now consumes the real UI authoring hook. Reuse its
// complete native/browser boundary and cleanup rather than piecemeal stubs.
import '../../../../ui/sources/dev/vitestSetup';
import { renderHook } from '../../../../ui/sources/dev/testkit/hooks/renderHook';
import { useNewSessionAuthoringState } from '../../../../ui/sources/components/sessions/new/hooks/screenModel/useNewSessionAuthoringState';
import { buildSessionSpawnNewInputV2FromAuthoringDraft } from '../../../../ui/sources/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { createNewSessionPromptStore } from '../../../../ui/sources/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import { DEFAULT_NEW_SESSION_AUTOMATION_DRAFT } from '../../../../ui/sources/sync/domains/automations/automationDraft';
import { resolveSessionModelSelectionDisposition } from '../../../../ui/sources/sync/domains/models/resolveSessionModelSelectionDisposition';
import { resolveSessionRoutePresentation } from '../../../../ui/sources/providers/session/resolveSessionRoutePresentation';
import { MetadataSchema } from '@happier-dev/session-core/state';
import { settingsParse } from '../../../../ui/sources/sync/domains/settings/settings';
import { sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import { projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { ConnectedAccountCatalogRowReadResponseV1Schema, emptyConnectedAccountCatalogRecordV1 }
  from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { readStoredCredentials } from '@/persistence';
import { createDaemonControlApp } from '../controlServer';
import { createOnHappySessionWebhook } from '../sessions/onHappySessionWebhook';
import { createSessionStartupReadinessHandler } from './sessionStartupReadiness';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority } from '../agentRuntime/refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { activatePendingInactiveSession } from '../sessions/activatePendingInactiveSession';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { awaitTrackedRunnerAgentSessionOpen, recordTrackedRunnerAgentSessionOpenAttestation } from '../agentRuntime/runnerAgentSessionOpenAttestation';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { trackedSessionForSingleSessionProcess, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

vi.mock('socket.io-client', () => ({ io: vi.fn() }));
// Process creation is the boundary here, so a host's systemd user scope is too.
vi.mock('@/daemon/platform/linux/linuxProcessLaunchScope', async original => ({
  ...await original<typeof import('@/daemon/platform/linux/linuxProcessLaunchScope')>(),
  buildSystemdScopedHappyCliLaunchSpec: async () => null,
}));

// Only process creation is replaced. Production daemon preparation creates
// the bootstrap/attach files; the admitted external Agent runs in this worker.
const os = { runner: null as null | ((args: readonly string[], environment: NodeJS.ProcessEnv) => void), pid: 0,
  entrypoint: '',
  refuseStart: false,
  child: null as ChildProcess | null,
  observed: [] as Array<{ executable: string; existingSessionFlag: boolean; argc: number }>,
};
function installProcessBoundary(): void {
  // Node's genuine CJS adapter is mutable; synchronize its named ESM bindings
  // so source modules loaded outside Vitest's mock graph use the same boundary.
  const require = createRequire(import.meta.url);
  const actual: typeof import('node:child_process') = require('node:child_process');
  const spawn = actual.spawn;
  vi.spyOn(actual, 'spawn').mockImplementation((...args: Parameters<typeof actual.spawn>) => {
    if (os.runner) os.observed.push({ executable: String(args[0]).split(/[\\/]/u).at(-1) ?? '',
      existingSessionFlag: Array.isArray(args[1]) && args[1].includes('--existing-session'),
      argc: Array.isArray(args[1]) ? args[1].length : 0 });
    if (os.runner && Array.isArray(args[1]) && args[1].some(value => value === '--existing-session')) {
      if (os.refuseStart) throw Object.assign(new Error('Controlled native start refused'), { code: 'EACCES' });
      // Startup markers validate live OS identity. Keep an owned process at
      // this boundary while the actual Agent runtime executes in this worker.
      const child = spawn(process.execPath, os.entrypoint ? [os.entrypoint]
        : ['-e', "process.stdin.once('data', () => process.exit(1)); process.stdin.resume()"], {
        detached: true, stdio: ['pipe', 'ignore', 'pipe'],
      });
      if (!child.pid) throw new Error('Controlled runner process did not start');
      os.child = child;
      os.pid = child.pid;
      const run = os.runner;
      os.runner = null;
      const environment = args[2]?.env ?? {};
      setImmediate(() => run(args[1] as string[], environment));
      return child;
    }
    return spawn(...args);
  });
  syncBuiltinESMExports();
}

// The source integration resolver handles cross-package aliases relative to their owner.
const server = '../../../../server/sources/';
const { createLightSqliteHarness }: typeof import('../../../../server/sources/testkit/lightSqliteHarness') = await import(server + 'testkit/lightSqliteHarness');
const { createAuthenticatedTestApp }: typeof import('../../../../server/sources/app/api/testkit/sqliteFastify') = await import(server + 'app/api/testkit/sqliteFastify');
const { registerSessionCreateOrLoadRoute }: typeof import('../../../../server/sources/app/api/routes/session/registerSessionCreateOrLoadRoute') = await import(server + 'app/api/routes/session/registerSessionCreateOrLoadRoute');
const { registerSessionListingRoutes }: typeof import('../../../../server/sources/app/api/routes/session/registerSessionListingRoutes') = await import(server + 'app/api/routes/session/registerSessionListingRoutes');
const { registerSessionLookupByTagsRoute }: typeof import('../../../../server/sources/app/api/routes/session/registerSessionLookupByTagsRoute') = await import(server + 'app/api/routes/session/registerSessionLookupByTagsRoute');
const { sessionPendingRoutes }: typeof import('../../../../server/sources/app/api/routes/session/pendingRoutes') = await import(server + 'app/api/routes/session/pendingRoutes');
const { registerSessionArchiveRoutes }: typeof import('../../../../server/sources/app/api/routes/session/registerSessionArchiveRoutes') = await import(server + 'app/api/routes/session/registerSessionArchiveRoutes');
const { registerSessionMessageRoutes }: typeof import('../../../../server/sources/app/api/routes/session/registerSessionMessageRoutes') = await import(server + 'app/api/routes/session/registerSessionMessageRoutes');
const { registerSessionTurnMutationRoute }: typeof import('../../../../server/sources/app/api/routes/session/registerSessionTurnMutationRoute') = await import(server + 'app/api/routes/session/registerSessionTurnMutationRoute');
const { accessKeysRoutes }: typeof import('../../../../server/sources/app/api/routes/accessKeys/accessKeysRoutes') = await import(server + 'app/api/routes/accessKeys/accessKeysRoutes');
const { machinesRoutes }: typeof import('../../../../server/sources/app/api/routes/machines/machinesRoutes') = await import(server + 'app/api/routes/machines/machinesRoutes');
const { db }: typeof import('../../../../server/sources/storage/db') = await import(server + 'storage/db');
const { registerTeamRoutes }: typeof import('../../../../server/sources/app/teams/registerTeamRoutes') = await import(server + 'app/teams/registerTeamRoutes');
const { resolveServerFeaturesForGating }: typeof import('../../../../server/sources/app/features/catalog/serverFeatureGate') = await import(server + 'app/features/catalog/serverFeatureGate');
const { createSessionPublisherPresence }: typeof import('../../../../server/sources/app/presence/sessionPublisherPresence') = await import(server + 'app/presence/sessionPublisherPresence');
const { writeSessionTeamCredentialBindingsInTx }: typeof import('../../../../server/sources/app/teams/credentials/sessionBinding') = await import(server + 'app/teams/credentials/sessionBinding');
const { inTx }: typeof import('../../../../server/sources/storage/inTx') = await import(server + 'storage/inTx');
const { getOrCreateServerIdentityId }: typeof import('../../../../server/sources/app/serverIdentity/serverIdentity') = await import(server + 'app/serverIdentity/serverIdentity');
const { setEligibleMachineAccessGrantInTx }: typeof import('../../../../server/sources/testkit/machineAccessGrant.testkit') = await import(server + 'testkit/machineAccessGrant.testkit');
const { registerQualifiedConnectedAccountCredentialRoutesV4 }: typeof import('../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4') = await import(server + 'app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4');
const { registerSessionPatchRoute }: typeof import('../../../../server/sources/app/api/routes/session/registerSessionPatchRoute') = await import(server + 'app/api/routes/session/registerSessionPatchRoute');
const { createQualifiedConnectedAccountServiceDigest, createQualifiedConnectedAccountGroupDigest,
  createQualifiedConnectedAccountIdentityDigest, createServiceAccountTokenIdentityFields }: typeof import('../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/identity') = await import(server + 'app/api/routes/connect/qualifiedConnectedAccounts/identity');

async function closeControlledRunner(): Promise<void> {
  const child = os.child; os.child = null;
  if (child && child.exitCode === null && child.signalCode === null) {
    child.stdin?.end();
    await once(child, 'exit');
  }
}

afterEach(async () => {
  os.runner = null;
  os.entrypoint = '';
  os.refuseStart = false;
  await closeControlledRunner();
  resetActiveAccountSettingsSnapshotForTests(); vi.restoreAllMocks();
  syncBuiltinESMExports();
});

// Bound before any journey spies on them: a second spy would call the first one's own replacement.
const writeDebug = logger.debug.bind(logger);
const writeInfo = logger.infoFile.bind(logger);

describe('Team Pool Session launch through Action/CLI and an external Agent', () => {
  let harness: Awaited<ReturnType<typeof createLightSqliteHarness>>;
  // Each fixture owns its Machine identities and database. Keep migration
  // setup outside each ordinary Session launch's existing budget.
  beforeEach(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-team-pool-journey-db-', env: {
      HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1', HAPPIER_FEATURE_CONNECTED_SERVICES_ACCOUNT_GROUPS__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
    } });
  }, 180_000);
  afterEach(async () => { await harness?.close(); });
  afterAll(async () => { await pluginReloadController.shutdown(); });

  const runJourney = async (brokerOnly: boolean, onTestFailed: TestContext['onTestFailed'], resumeOnly = false, uiAuthoring: boolean | 'profile' = false,
    startupOutcomes?: readonly ('exited' | 'acknowledged' | 'misbound')[], pendingRestart = false, preRunnerRefusalOnly = false,
    /** The person chose their pool itself, or a gateway that spends it. */
    ownPool?: 'direct' | 'gateway') => withTempHappyCliEntrypoint(async entrypoint => {
    let phase = 'setup';
    let borrowedActive = false;
    let beforeSessionWrite: (() => Promise<unknown>) | undefined;
    let runnerFailure: string | null = null;
    const answersObserved: string[] = [];
    const completedIngresses: string[] = [];
    const brokerRefusals: unknown[] = [];
    const sessionBrokerOpens: Array<{
      kind: 'initial' | 'refresh';
      authority: Extract<ReturnType<typeof ProviderBrokerOpenResponseV1Schema.parse>, { ok: true }>['authority'];
    }> = [];
    const homeRequestPaths: string[] = [];
    const machineRpcMethods: string[] = [];
    const prelaunchExecutionMachineIds: unknown[] = [];
    let prelaunchProjectionActive = false;
    let readLaunchPhases: () => unknown = () => [];
    let readAcceptedBindingLogs: () => readonly unknown[] = () => [];
    let readLaunchMessages: () => readonly string[] = () => [];
    let readReadinessFailures: () => unknown = () => [];
    const readinessErrors: unknown[] = [];
    onTestFailed(() => { console.error('Team Pool deciding failure', { phase, runnerFailure, answersObserved, completedIngresses,
      brokerRefusals, homeRequestPaths, machineRpcMethods, launchPhases: readLaunchPhases(), launchMessages: readLaunchMessages(),
      readinessFailures: readReadinessFailures(), readinessErrors, os: os.observed }); });
    const surface = brokerOnly ? 'broker-catalog' : 'shared';
    const launchEnv = createSpawnHappyCliEnvScope();
    launchEnv.patch({ HAPPIER_CLI_SUBPROCESS_RUNTIME: 'node', HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: entrypoint,
      HAPPIER_MANAGED_NODE_BIN: process.execPath, HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '0',
      // The executor may itself be launched by a runtime-backed Stack. That
      // immutable-closure identity is not this disposable OS fixture's runtime.
      HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED: undefined,
      HAPPIER_CLI_SUBPROCESS_DIST_ENTRYPOINT: undefined,
      HAPPIER_CLI_SUBPROCESS_DAEMON_DIST_CLOSURE_FINGERPRINT: undefined,
      HAPPIER_CLI_SUBPROCESS_STACK_RUNTIME_STATE_PATH: undefined,
      HAPPIER_WINDOWS_SESSION_RUNNER_BINARY: undefined,
      HAPPIER_STACK_REPO_DIR: undefined,
      HAPPIER_STACK_CLI_ROOT_DIR: undefined,
      HAPPIER_STACK_STACK: undefined,
    });
    const directory = await mkdtemp(join(tmpdir(), 'happier-team-pool-journey-'));
    if (startupOutcomes) os.entrypoint = writeExecutableShimSync({ dir: join(directory, 'child', 'src'), fileName: 'index.mjs',
      // Trigger Node's own loader failure, not a manufactured launch-error DTO.
      // Production stderr capture must carry its cause to the strict Action sink.
      contents: "process.stdin.once('data', async () => { await import('startcanary-h48-missing-package'); }); process.stdin.resume();\n" });
    else os.entrypoint = writeExecutableShimSync({ dir: join(directory, 'child', 'src'), fileName: 'index.mjs',
      // Real readiness resolves the owned runner's entrypoint and process identity.
      contents: "process.stdin.once('data', () => process.exit(1)); process.stdin.resume();\n" });
    // The native CLI is an OS boundary: install the same version-only shim
    // used by the managed-gateway composition; no native credential is supplied.
    const nativeCli = writeExecutableShimSync({ dir: directory, fileName: process.platform === 'win32' ? 'managed-run-agent.cmd' : 'managed-run-agent',
      contents: process.platform === 'win32' ? '@echo off\r\necho 1.0.0\r\n' : '#!/bin/sh\necho 1.0.0\n' });
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'PATH',
      'HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID', 'HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY',
      'HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PUBLIC_KEY']);
    env.patch({ HAPPIER_HOME_DIR: join(directory, 'worker'), PATH: `${directory}${delimiter}${process.env.PATH ?? ''}` }); reloadConfiguration();
    const routeSigningSeed = new Uint8Array(32).fill(43);
    env.patch({ HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: 'broker-catalog',
      HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: Buffer.from(routeSigningSeed).toString('base64url'),
      HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PUBLIC_KEY: Buffer.from(tweetnacl.sign.keyPair.fromSeed(routeSigningSeed).publicKey).toString('base64url') });
    // Use the pinned broker's real upstream family/model registry. The
    // independent external Agent is installed only on the worker.
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const worker = await createManagedRunLaunchFixture({ directory: join(directory, 'agent'), happyHomeDir: configuration.happyHomeDir,
      controller: pluginReloadController, physicalGateway: true, signedOutAgentCli: true, readUpstreamAnswer: true,
      includeBundledDeclarations: true,
      ...(uiAuthoring === true ? { supportsReasoningEffort: true, reasoningEffortValues: ['low', 'high'] } : {}),
      // The person's own gateway signs its Agents in with a bearer token.
      ...(ownPool === 'gateway' ? {} : { runtimeCredentialHeader: { name: 'x-api-key', format: 'raw' as const } }),
      ...(ownPool ? { gatewayAccountService: service, connectedAccountModels: [{ id: 'gpt-5.6-luna', name: 'gpt-5.6-luna' }],
        sourceEnvelopeTransport: 'cpx-v1' as const,
        resolveAccountTarget: async (_target: unknown, signal: AbortSignal) => { signal.throwIfAborted();
          if (borrowedActive) throw new Error('A borrowed member is not an Account of this person');
          return {
          account: { service, accountId: 'own-account' }, displayName: 'Own', group: { groupId: 'own-pool', generation: 1 } }; } } : {}),
      connectedAccounts: [{ purpose: 'primary', service, required: false, credentialKinds: ['oauth'], materializationKinds: ['httpHeaders'] }] });
    const source = createSharedGatewayRegistryTestkit({ directory: join(directory, 'source'),
      includeBundledDeclarations: true,
      resolveAccountTarget: async (_target, signal) => { signal.throwIfAborted(); return {
        account: { service, accountId: 'synthetic-pool-member' }, displayName: 'Pool', group: { groupId: 'pool', generation: 1 } };
      } });
    const requests: unknown[] = [];
    const sourceRpcFailures: unknown[] = [];
    const carrier = createServer(async (request, response) => {
      if (request.method === 'DELETE' && request.url === PROVIDER_BROKER_PRIVATE_CLOSE_PATH) {
        response.writeHead(204).end(); return;
      }
      if (request.url === PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH) {
        response.writeHead(204, { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: '/v1' }).end(); return;
      }
      if (request.method !== 'POST') {
        response.writeHead(404).end(); return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString('utf8');
      if (!body) { response.writeHead(400).end(); return; }
      requests.push(JSON.parse(body));
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ output_text: 'TEAM_POOL_NATIVE_SENTINEL' }));
    });
    carrier.listen(0, '127.0.0.1'); await once(carrier, 'listening');
    const carrierAddress = carrier.address();
    if (!carrierAddress || typeof carrierAddress === 'string') throw new Error('Missing controlled carrier');
    const app = createAuthenticatedTestApp();
    const authentication = { env: process.env, authority: 'present_user', authenticationEvidence: [], tokenEpoch: 0 } as const;
    let releaseSource: (() => Promise<void>) | undefined;
    try {
      // Each journey installs into a new physical Home. Publish that Home's real
      // registry before readiness consumes the suite's canonical daemon controller.
      if (!worker.gateway) throw new Error('Expected physical worker gateway');
      const workerAgent = worker.contributes.agents.find(agent => agent.id === worker.agentId);
      if (!workerAgent?.pluginId) throw new Error('Expected external worker Agent');
      const changedPluginIds = [worker.gateway.pluginId, workerAgent.pluginId];
      const currentRegistry = await worker.gateway.createRegistry(new Set(changedPluginIds));
      expect(await pluginReloadController.adoptPreparedRuntimeRegistry({ registry: currentRegistry, changedPluginIds,
        runningSessionDisposition: 'retainRunningSessions' })).toMatchObject({ ok: true });
      await worker.lease.release();
      worker.lease = await acquireAuthoritativePluginRuntimeRegistryLease();
      await worker.lease.registry.activateContributionsOnDemand([{ pluginId: 'acme.managed-run', family: 'agents', localId: 'agent' }]);
      expect(worker.lease.registry.agentRuntimesByAgentId.has(worker.agentId)).toBe(true);
      const agentEntry = await worker.lease.registry.acquireAgentCatalogEntry?.(worker.agentId);
      const auth = await agentEntry?.getCliAuthSpec?.();
      expect(await auth?.detectAuthStatus?.({ resolvedPath: nativeCli, processEnv: { ...process.env, RUN_NATIVE_API_KEY: '' } }))
        .toMatchObject({ state: 'logged_out' });
      await source.install(source.pluginId, '1.0.0', true);
      const sourceLease = await source.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: () => source.createRegistry(new Set()) });
      releaseSource = async () => { await sourceLease.release(); };
      expect(sourceLease.registry.contributes.agentDefinitionsById.has(worker.agentId)).toBe(false);
      const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
      const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
      const team = await db.team.create({ data: { name: 'Pool journey' } });
      const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: 'member' } });
      await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: 'owner' } });
      const broker = await db.machine.create({ data: { id: `broker-${surface}`, accountId: custodian.id, metadata: '{}', kind: 'persistent', active: true,
        operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] }, irohMachineEndpoint: { protocolVersions: [1], endpointId: 'b'.repeat(64) } }, operationProtocolCapabilitiesRevision: 1 } });
      const homeIdentityId = await getOrCreateServerIdentityId();
      const workerAccountId = pendingRestart ? custodian.id : recipient.id;
      const workerInstallationId = crypto.randomUUID();
      const workerCapabilities = { irohMachineEndpoint: { protocolVersions: [1], endpointId: 'a'.repeat(64) },
        sessionInputAdmission: { protocolVersions: [1, 2] } };
      await db.machine.create({ data: { id: worker.machineId, accountId: workerAccountId, installationId: workerInstallationId,
        metadata: encodePlainMachineStoredContent({ host: 'worker', platform: process.platform, happyCliVersion: 'test',
          homeDir: directory, happyHomeDir: worker.happyHomeDir }),
        dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
        kind: 'persistent', active: true, operationProtocolCapabilities: workerCapabilities, operationProtocolCapabilitiesRevision: 1 } });
      if (pendingRestart) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
        actorAccountId: custodian.id, machineId: worker.machineId,
        principal: { kind: 'account', accountId: recipient.id }, level: 'view',
      }))).toMatchObject({ kind: 'saved', readiness: 'ready' });
      const pool = await db.connectedServiceAuthGroup.create({ data: { accountId: custodian.id, servicePluginId: service.pluginId,
        serviceLocalId: service.localId, qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
        qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId: 'pool' }), groupId: 'pool', policyJson: '{}' } });
      const sourceAccount = { service, accountId: 'synthetic-pool-member' };
      const credential = await db.serviceAccountToken.create({ data: { accountId: custodian.id,
        ...createServiceAccountTokenIdentityFields({ ref: sourceAccount, authenticationModeId: 'manual' }),
        token: Buffer.from('synthetic-source-credential'), metadata: { v: 4, storage: 'stored_envelope_v1',
          credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', values: { scopes: [] } } } });
      await db.connectedServiceAuthGroupMember.create({ data: { groupDbId: pool.id, accountId: custodian.id,
        credentialId: credential.id, qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
        qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId: 'pool' }),
        qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(sourceAccount), priority: 0, enabled: true } });
      const target = { kind: 'group' as const, service, groupId: 'pool' };
      const binding = { v: 1 as const, kind: 'connected_pool' as const, target, poolIncarnation: pool.id };
      const resource = await db.teamCredentialResource.create({ data: { teamId: team.id, custodianAccountId: custodian.id,
        displayName: 'Shared Pool', enabled: true, disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
        sourceBindingJson: JSON.stringify(binding), requestPolicyJson: null, brokerMachineId: broker.id,
        memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: 'brokered' } } } });
      const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: recipient.id })).toString('base64url')}.fixture`, encryption: null } as const;
      const empty = splitProviderSettingsV1(ProviderSettingsV1Schema.parse(DEFAULT_PROVIDER_SETTINGS_V1)).catalog;
      const recipientSnapshot = { ...worker.snapshot, scopeKey: resolveAccountSettingsScopeKey(credentials),
        settings: AccountSettingsSchema.parse({}), providerConnectionsCatalog: { status: 'ready' as const, revision: 1, catalog: empty } };
      setActiveAccountSettingsSnapshot(recipientSnapshot);
      const ownGatewayCatalog = splitProviderSettingsV1({ ...worker.providerSettings,
        manualModelsByConnectionId: { 'run-gateway': [{ id: 'gpt-5.6-luna', addedAt: 1 }] },
        connections: worker.providerSettings.connections.map(connection => ({ ...connection,
          purposeBindingDefaults: { upstream: { kind: 'group' as const, service, groupId: 'own-pool' } } })) }).catalog;
      const unavailable = async (): Promise<never> => { throw new Error('Unexpected private source mutation'); };
      const sourceAgentId = readAgentRoutingIdForContributionIdentity(
        indexAgentRoutingIdsByContributionIdentity([...sourceLease.registry.contributes.agentDefinitionsById.values()]),
        { pluginId: service.pluginId, localId: 'codex' },
      );
      if (!sourceAgentId) throw new Error('Expected the source Agent declaration');
      const sourceRuntime = createRuntimeProviderModelManagementServices({ teamCredentialShareAdmission: plainShareAdmission(), machineId: broker.id, happyHomeDir: source.happyHomeDir,
        featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => recipientSnapshot,
        acquireRuntimeLease: async () => ({ ...sourceLease, release: async () => {} }), modelSettingsMutation: unavailable,
        resolveManagedPurposeBindingIntentSelection: source.purposeBindingOwner.resolveBindingIntentSelection,
        // The subscribed source Agent is a process boundary. Keep the real
        // Team catalog projection, including the selected Pool member's probe.
        async invokeConnectedAccountNativeModels(request, signal) {
          signal.throwIfAborted();
          expect(request).toMatchObject({ id: `cli.${sourceAgentId}`, method: 'probeModels', params: {
            connectedServices: { v: 2, bindingsByServiceId: {
              [qualifiedConnectedAccountPreferenceServiceKey(service)]: { source: 'connected', profileId: sourceAccount.accountId },
            } },
          } });
          return { ok: true, result: AgentModelsProbeObservationSchema.parse({ agentId: sourceAgentId, source: 'dynamic',
            availableModels: [{ id: 'gpt-5.6-luna', name: 'gpt-5.6-luna', ...(uiAuthoring === true ? {
              modelOptions: [{ id: 'reasoning_effort', name: 'Thinking', type: 'select', currentValue: 'high',
                options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }],
            } : {}) }], supportsFreeform: false }) };
        },
      });
      const project = (application: import('@happier-dev/protocol').ProviderBrokerApplicationBindingV1) => sourceRuntime.projectModels({
        machineId: broker.id, agentTargetKey: worker.agentTargetKey, connectedAccountTarget: target,
        sourceCatalog: true, application, refreshPolicy: 'current_only' });
      app.addHook('onRequest', async request => {
        homeRequestPaths.push(`${request.method} ${request.url.split('?')[0]}`);
        request.headers['x-test-user-id'] = recipient.id;
        request.authTokenEpoch = recipient.tokenEpoch;
      });
      const resourceCatalogPaths = new Set([
        bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', { teamId: team.id }).path,
        bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', {
          teamIds: [team.id], resourceIds: [resource.id],
        }).path,
      ]);
      app.addHook('preHandler', async request => {
        const input = request.body ?? request.query;
        if (prelaunchProjectionActive && resourceCatalogPaths.has(request.url.split('?')[0]!)
          && typeof input === 'object' && input !== null && ('application' in input || 'applications' in input)) {
          prelaunchExecutionMachineIds.push('executionMachineId' in input ? input.executionMachineId : undefined);
        }
      });
      app.addHook('onSend', async (request, _reply, payload) => {
        if (request.url !== PROVIDER_BROKER_OPEN_HTTP_PATH_V1 || typeof payload !== 'string') return;
        const result = ProviderBrokerOpenResponseV1Schema.safeParse(JSON.parse(payload));
        if (!result.success) return;
        const openRequest = ProviderBrokerOpenRequestV1Schema.parse(request.body);
        const refresh = Boolean(openRequest.refreshAuthority);
        if (result.data.ok) {
          if (openRequest.consumer.kind === 'session') {
            sessionBrokerOpens.push({ kind: refresh ? 'refresh' : 'initial', authority: result.data.authority });
          }
        } else {
          brokerRefusals.push({ reasonCode: result.data.reasonCode, refresh });
        }
      });
      let brokerOnline = true;
      app.decorate('machineDaemonPresence', { in: () => ({ fetchSockets: async () => [
        { data: { clientType: 'machine-scoped', userId: workerAccountId, machineId: worker.machineId } },
        ...(brokerOnline ? [{ data: { clientType: 'machine-scoped', userId: custodian.id, machineId: broker.id } }] : []),
      ] }) });
      // RPC is the cross-Machine boundary; retain the real Home route and
      // source runtime beneath it, including their strict request consumers.
      app.decorate('forwardRpcForUser', async (request: Readonly<{ method: string; params: unknown }>) => {
        try {
        if (request.method.endsWith(`:${RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION}`)) return {
          ok: true, result: await sourceRuntime.projectModels(DaemonProviderModelProjectionRequestV1Schema.parse(request.params)) };
        if (request.method.endsWith(`:${RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY}`)) return {
          ok: true, result: await sourceRuntime.resolveTeamCredentialBrokerEligibility(DaemonProviderTeamCredentialBrokerEligibilityRequestV1Schema.parse(request.params)) };
        throw new Error(`Unexpected source RPC ${request.method}`);
        } catch (error) { sourceRpcFailures.push(error); throw error; }
      });
      registerSessionCreateOrLoadRoute(app); registerSessionListingRoutes(app); accessKeysRoutes(app);
      registerSessionLookupByTagsRoute(app);
      sessionPendingRoutes(app);
      registerSessionArchiveRoutes(app);
      registerSessionMessageRoutes(app);
      registerSessionTurnMutationRoute(app);
      machinesRoutes(app);
      registerTeamRoutes(app);
      if (ownPool) {
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        app.addHook('preHandler', async request => { if (request.method === 'PATCH') await beforeSessionWrite?.(); });
        registerSessionPatchRoute(app);
      }
      app.get('/v1/features', async () => resolveServerFeaturesForGating(process.env));
      app.get('/v1/account/profile', async () => AccountProfileResponseSchema.parse({ id: recipient.id }));
      app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
      app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
      const profileId = 'team-model-profile';
      let profileRows: unknown[] = [];
      if (uiAuthoring === 'profile') {
        app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
        app.get('/v1/account/entity-rows/profiles', async () => ({ status: 'listed', rows: profileRows,
          nextCursor: null, complete: true, referenceGuardRevision: 1, transferControl: { status: 'absent' }, diagnostics: [] }));
        app.get('/v1/account/entity-rows/profiles/reference-guard', async () => ({ status: 'ready', revision: 1 }));
        app.get('/v1/account/entity-rows/profiles/transfer', async () => ({ status: 'absent' }));
        app.get('/v1/artifacts', async () => ({
          items: [], hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 },
        }));
        app.get('/v1/account/authoring-memory/lastUsedProfile', async () => ({
          status: 'present', revision: 1, content: { t: 'plain', v: null },
        }));
      }
      app.get('/v1/account/entity-rows/connected-accounts/purposes', async () => ConnectedAccountCatalogRowReadResponseV1Schema.parse({
        status: 'present', revision: 1, content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1('purposes') },
      }));
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('Missing Home address');
      const origin = `http://127.0.0.1:${address.port}`;
      // Directory preflight and readiness go to the selected Machine over
      // its socket. Replace delivery, then invoke the real receiving owners.
      const requesterRpc = new RpcHandlerManager({ scopePrefix: worker.machineId, localMachineId: worker.machineId,
        encryptionMode: 'plain', logger() {}, authorizeRequest: request => authorizeMachineRpcRequest(request, {
          machineId: worker.machineId, resolveCustodianAccountId: async () => workerAccountId,
          resolveInstallationId: () => workerInstallationId, resolveHomeServerIdentityId: async () => homeIdentityId,
          verifyMachineAdmission: async () => true,
        }, 'authenticated_home_socket') });
      registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: requesterRpc });
      registerDaemonContributionRegistryProjectionHandler(requesterRpc, {
        resolveRuntimeRegistry: async () => worker.lease.registry,
        resolveInstalledPackages: async () => [],
      });
      registerMachineAgentInstallJobRpcHandlers({ rpcHandlerManager: requesterRpc });
      registerCapabilitiesHandlers(requesterRpc, { filesystemEffectAdmission: createFilesystemEffectAdmission({
        resolveHomeServerIdentityId: async () => homeIdentityId,
        ...(pendingRestart ? { async executeNativeRpc({ method }) {
          // The guest native worker is an OS process boundary. This fixture
          // leaves optional readiness observation to the admitted launch.
          expect(method).toBe(RPC_METHODS.CAPABILITIES_DETECT);
          return { protocolVersion: 1, results: { [`cli.${worker.agentId}`]: {
            ok: false, checkedAt: 1, error: { code: 'unknown-capability', message: 'Capability is not registered' },
          } } };
        } } : {}),
      }) });
      const machineRpcPrefix = `${worker.machineId}:`;
      bindApiSessionSocketMock(vi.mocked(io), createApiSessionSocketStub({
        async emitWithAck(event, packet) {
          if (event !== SOCKET_RPC_EVENTS.CALL || !packet || typeof packet !== 'object'
            || !('method' in packet) || !('params' in packet)
            || typeof packet.method !== 'string' || !packet.method.startsWith(machineRpcPrefix)) {
            throw new Error(`Unexpected Machine socket message (${event})`);
          }
          machineRpcMethods.push(packet.method.slice(machineRpcPrefix.length));
          const result = await requesterRpc.handleRequest({ method: packet.method, params: packet.params,
            callerAuthority: 'present_user', machineAdmission: { actorAccountId: recipient.id,
              custodianAccountId: workerAccountId, machineId: worker.machineId, installationId: workerInstallationId,
              role: pendingRestart ? 'use' : 'manage', encryptionMode: 'plain' } }, undefined, 'authenticated_home_socket');
          return { ok: true, result };
        },
      }));
      await runWithServerHttpBaseUrl(origin, async () => {
        // Reuse the gateway testkit's persistent-credential boundary with
        // this journey's recipient, preserving real Account-currentness checks.
        if (uiAuthoring) {
          vi.mocked(readStoredCredentials).mockResolvedValue(credentials);
        }
        const homeDomainAction = createAccountServerActionDeps({ token: credentials.token, credentials }).homeDomainAction!;
        const applications = projectAgentProviderBrokerApplications({ registry: worker.lease.registry.contributes,
          agentTargetKey: worker.agentTargetKey, acceptedProtocols: readLeasedAgentProviderRequirements({ lease: worker.lease, agentId: worker.agentId })!.acceptsProtocols });
        const resources = await readSessionTeamCredentialResourceCatalog({ homeDomainAction, applications, teamIds: [team.id] });
        expect(applications.length).toBeGreaterThan(0);
        expect(sourceRpcFailures).toEqual([]);
        const offered = resources.flatMap(row => row.providerModels).find(row => row.descriptor.id === 'gpt-5.6-luna');
        expect(offered, JSON.stringify(resources)).toBeDefined();
        if (!offered) throw new Error('Home did not offer the source gpt-5.6-luna row');
        if (uiAuthoring === 'profile') {
          const profile = { v: 3, id: profileId, name: 'Team model', createdAt: 1, updatedAt: 1,
            preferredAgentTargetKey: worker.agentTargetKey,
            preferredModelSelection: { v: 2, updatedAt: 1, ref: {
              source: 'team_resource', teamId: team.id, resourceId: resource.id,
              expectedResourceRevision: resource.revision, deliveryMode: 'brokered',
              agentTargetKey: worker.agentTargetKey, modelId: offered.descriptor.id,
            } } };
          profileRows = [{ id: profileId, revision: 1, content: { t: 'plain', v: {
            v: 1, id: profileId, definition: { kind: 'inline', profile },
            enabled: true, promptStack: [], secretBindings: {},
          } } }];
        }
        if (brokerOnly) {
          phase = 'catalog:broker-open';
          const session = await db.session.create({ data: { accountId: recipient.id, tag: crypto.randomUUID(),
            metadata: '{}', active: true } });
          await db.accessKey.create({ data: { accountId: recipient.id, machineId: worker.machineId, sessionId: session.id, data: '{}' } });
          expect(await inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, { accountId: recipient.id, sessionId: session.id,
            authentication, intents: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
              expectedResourceRevision: resource.revision, teamId: team.id, deliveryMode: 'brokered' }] }))).toEqual({ ok: true });
          const response = await app.inject({ method: 'POST', url: PROVIDER_BROKER_OPEN_HTTP_PATH_V1,
            payload: { v: 1, resourceId: resource.id, expectedResourceRevision: resource.revision,
              initiatorMachineId: worker.machineId, consumer: { kind: 'session', sessionId: session.id },
              application: offered.application, modelId: offered.descriptor.id, sourceRevision: offered.sourceRevision } });
          const opened = ProviderBrokerOpenResponseV1Schema.parse(response.json());
          expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, authority: { payload: { resourceId: resource.id,
            sourceRevision: offered.sourceRevision, application: offered.application,
            target: { machineId: broker.id } } } });
          return;
        }
        const recipientRuntime = createRuntimeProviderModelManagementServices({ machineId: worker.machineId, happyHomeDir: worker.happyHomeDir,
          featureGate: { isEnabled: () => true }, getAccountSettingsSnapshot: () => recipientSnapshot,
          acquireRuntimeLease: async () => ({ ...worker.lease, release: async () => {} }), modelSettingsMutation: unavailable });
        const local = await recipientRuntime.projectModels({ machineId: worker.machineId, agentTargetKey: worker.agentTargetKey,
          teamCredentialResources: resources, refreshPolicy: 'current_only' });
        expect(local).toMatchObject({ status: 'success', groups: [] });
        if (local.status !== 'success') throw new Error('Worker compatibility unavailable');
        const qualified = local.teamCredentialResources?.flatMap(row => row.providerModels)
          .find(row => row.selection.modelId === offered.descriptor.id);
        expect(qualified).toMatchObject({ compatibility: { result: { status: 'experimental' }, confirmed: true } });
        // D23: launch the Team route without creating a recipient confirmation.
        expect(recipientSnapshot.providerConnectionsCatalog.catalog.experimentalBindingConfirmations).toEqual([]);
        setActiveAccountSettingsSnapshot(ownPool !== 'gateway' ? recipientSnapshot : { ...recipientSnapshot, settingsVersion: recipientSnapshot.settingsVersion + 1,
          providerConnectionsCatalog: { status: 'ready', revision: 2, catalog: ownGatewayCatalog } });
        const api = await ApiClient.create(credentials);
        api.setLocalMachineId(worker.machineId);
        const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device-local-key.json') });
        installProcessBoundary();
        // The readiness scenarios share one physical Home and daemon registry.
        for (const startupOutcome of startupOutcomes ?? [undefined]) {
        // One process owns its applied registry for both independent ingress cases.
        for (const surface of (uiAuthoring ? ['ui'] as const : resumeOnly ? ['cli'] as const : ['cli', 'rpc'] as const)) {
        phase = `${surface}:launch`;
        const requestStart = requests.length;
        const tracked = new Map<SessionTrackingKey, import('../types').TrackedSession>();
        const sessionChanges = createSessionLiveWorkProducer({
          readSessions: () => [...tracked.values()],
          readActivity: async () => ({ session: 'unknown', input: 'unknown' }),
        });
        const awaiters = new Map<SessionTrackingKey, (session: import('../types').TrackedSession) => void>();
        const resolvers = new Map<SessionTrackingKey, (result: import('@/session/shared/spawnSessionContract').SpawnSessionResult) => void>();
        const timeouts = new Map<SessionTrackingKey, NodeJS.Timeout>();
        // Production spawns mint the Session key; the controlled runner knows only its pid.
        const trackedForPid = (pid: number | undefined) => pid === undefined ? undefined : trackedSessionForSingleSessionProcess(tracked, pid);
        const keyForPid = (pid: number | undefined) => trackedForPid(pid)?.trackingKey as SessionTrackingKey;
        const spawnResourceCleanupByKey = new Map();
        const sessionAttachCleanupByKey = new Map();
        const exitTasks: Promise<void>[] = [];
        const onChildExited = createOnChildExited({ trackedSessionsByKey: tracked,
          spawnResourceCleanupByKey, sessionAttachCleanupByKey, getApiMachineForSessions: () => null });
        const readiness = createSessionStartupReadinessHandler({
          onHappySessionWebhook: createOnHappySessionWebhook({ trackedSessionsByKey: tracked, spawnAwaiterByKey: awaiters,
            deviceLocalSecretStorage }),
          reconcileCanonicalReadiness: async candidate => {
            await refreshTrackedRunnerAgentRuntimeDaemonServiceAuthority({ happyHomeDir: configuration.happyHomeDir,
              publicReleaseRing: configuration.publicReleaseRing, httpPort: 4321, sessionId: candidate.happySessionId!, tracked: candidate,
              resolveCurrentRetainedAgent: async ({ agentId }) => {
                const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
                try {
                  const registration = lease.registry.agentRuntimesByAgentId.get(agentId);
                  if (!registration?.sessionRunnerFactoryBinding || !registration.isCurrent()) throw new Error('Missing retained Agent');
                  return registration.sessionRunnerFactoryBinding;
                } finally { await lease.release(); }
              }, reserveManagedDependencyRetention: async retained => {
                const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
                try {
                  return lease.registry.reserveManagedDependencyRetention?.(retained)
                    ?? { retention: { v: 1, sourceCustodies: [], qualifiedDependencyIds: [] }, release() {} };
                } finally { await lease.release(); }
              },
            });
          }, reconcileFollowUp: async () => {},
          onFollowUpError: error => { throw error; },
        });
        const control = createDaemonControlApp({ getChildren: () => [...tracked.values()], machineId: worker.machineId,
          spawnSession: async () => { throw new Error('Unexpected recursive spawn'); },
          stopSession: async () => ({ status: 'not_found' }), requestShutdown() {}, controlToken: 'startup-token',
          onHappySessionWebhook: async (...args) => {
            try { await readiness(...args); }
            catch (error) { readinessErrors.push(error); throw error; }
          } });
        let runner: Promise<void> | undefined;
        const ownPoolPurpose = { consumer: worker.gateway.identity, purpose: 'upstream' };
        const ownPoolChosenRef = ownPool === 'gateway'
          ? { providerConnectionId: 'run-gateway', agentTargetKey: worker.agentTargetKey, modelId: offered.descriptor.id }
          : { source: 'connected_account' as const, purpose: ownPoolPurpose, endpointTemplateId: 'api',
            agentTargetKey: worker.agentTargetKey, modelId: offered.descriptor.id };
        // A gateway names its pool itself; the Session binds no Account.
        const ownPoolServices = ownPool === 'gateway' ? { v: 2 as const, bindingsByServiceId: {} } : { v: 2 as const, bindingsByServiceId: { [`${service.pluginId}/${service.localId}`]: {
          source: 'connected' as const, selection: 'group' as const, groupId: 'own-pool' } } };
        const launchedOn: string[] = [];
        let ownPoolChoice = ownPool;
        let restartAttempt = false;
        const startupFailures: unknown[] = [];
        let sessionId = '';
        let retainedModelSelection: SpawnSessionOptions['modelSelection'];
        let closePublisher: (() => Promise<unknown>) | undefined;
        os.pid = process.pid + 1_000_000;
        const lifetime = new AbortController();
        const runControlledRunner: NonNullable<typeof os.runner> = (args, environment) => { runner = (async () => {
          prelaunchProjectionActive = false;
          phase = `${surface}:startup-custody`;
          const startup = trackedForPid(os.pid);
          if (!startup || await startup.acceptedSpawnMarkerGate === false) throw new Error('Daemon did not accept startup custody');
          const index = args.indexOf('--existing-session'); sessionId = args[index + 1]!;
          const attachPath = environment.HAPPIER_SESSION_ATTACH_FILE;
          if (!attachPath) throw new Error('Real daemon omitted protected attach');
          const parsed = partitionProviderSessionArgs({ args, providerSubcommand: args[0] });
          const launch = buildPluginHostSessionRuntimeOptions(buildPluginSessionBindingInput({
            ...parsed, credentials, directory, sessionAttachFilePath: attachPath,
            backendTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
          }));
          expect(launch.existingSessionId).toBe(sessionId);
          expect(launch.teamCredentialBindings).toBeUndefined();
          expect(launch.modelSelection?.ref).toMatchObject({ agentTargetKey: worker.agentTargetKey, modelId: 'gpt-5.6-luna' });
          retainedModelSelection = launch.modelSelection;
          // The accepted slot travels in protected attach, not fresh-create argv.
          const attach = SessionAttachPayloadV2Schema.parse(JSON.parse(await readFile(attachPath, 'utf8')));
          if (!attach.snapshot) throw new Error('Missing committed Session snapshot');
          const metadata = attach.snapshot.ownerMetadata ? projectSessionOwnerCompatibilityViewV1({
            sharedMetadata: attach.snapshot.metadata, ownerMetadata: attach.snapshot.ownerMetadata,
          }) : attach.snapshot.metadata;
          const acceptedTeamBinding = attach.snapshot.acceptedTeamCredentialBinding;
          if (ownPoolChoice) {
            // Whatever pays for it, the person's choice stays the pool.
            const choice = ownPool === 'gateway' ? { providerConnectionId: 'run-gateway' } : { source: 'connected_account', purpose: ownPoolPurpose };
            expect(launch.modelSelection?.ref).toMatchObject(choice);
            expect(metadata.modelSelectionIntentV2?.ref ?? metadata.modelSelectionIntentV1?.selection).toMatchObject(choice);
            expect(JSON.parse(environment.HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_JSON ?? 'null'), 'the pool stays the Session\'s Account')
              .toEqual(ownPoolServices);
            const directAdmission = startup.spawnOptions?.connectedAccountProviderAdmissionV1;
            if (ownPool === 'gateway') {
              expect(directAdmission).toBeUndefined();
              launchedOn.push(environment.RUN_PROVIDER_URL || startup.spawnOptions?.providerBindingMetadataV1 ? 'gateway' : 'borrowed');
            } else {
              if (directAdmission) expect(directAdmission.accountAtAdmission).toEqual({ service, accountId: 'own-account' });
              launchedOn.push(directAdmission ? 'own account' : 'borrowed');
            }
          }
          if (ownPool && !acceptedTeamBinding?.resourceId) {
            const own = trackedForPid(os.pid);
            const acceptWebhook = awaiters.get(keyForPid(os.pid));
            if (!own || !acceptWebhook) throw new Error('Daemon webhook custody is unavailable');
            acceptWebhook(own);
            return;
          }
          if (!acceptedTeamBinding || !('teamId' in acceptedTeamBinding) || !acceptedTeamBinding.teamId) {
            throw new Error('Missing committed Team binding');
          }
          const { teamId: acceptedTeamId, deliveryMode } = acceptedTeamBinding;
          expect(acceptedTeamBinding).toMatchObject({
            resourceId: resource.id, teamId: team.id, deliveryMode: 'brokered',
          });
          if (startupOutcome) {
            // Birth and protected Team binding are already committed, while
            // the real spawn owner still holds its exact pending waiter.
            expect(awaiters.has(keyForPid(os.pid))).toBe(true);
            expect(startup.happySessionId).toBe(sessionId);
            expect(startup.spawnOptions?.existingSessionId).toBe(sessionId);
            if (startupOutcome !== 'exited') {
              const response = await control.inject({ method: 'POST', url: '/session-started',
                headers: { 'x-happier-daemon-token': startupOutcome === 'misbound' ? 'wrong-token' : 'startup-token' },
                payload: { sessionId, metadata: createTestMetadata({ hostPid: os.pid, startedBy: 'daemon',
                  happyHomeDir: configuration.happyHomeDir, path: directory }) } });
              expect(response.statusCode, response.body).toBe(startupOutcome === 'misbound' ? 401 : 200);
              if (startupOutcome === 'acknowledged') return;
              expect(awaiters.has(keyForPid(os.pid))).toBe(true);
            }
            const child = os.child;
            if (!child) throw new Error('Missing controlled child');
            const exited = once(child, 'exit');
            child.stdin?.write('exit');
            expect((await exited)[0]).toBe(1);
            return;
          }
          if (uiAuthoring) {
            const recipe = metadata.sessionCreationCorrespondenceV1?.recipe;
            // The birth recipe names the Profile and the model its start resolved, so a replay starts the same one.
            expect(recipe).toMatchObject({ profileId: uiAuthoring === 'profile' ? profileId : null, modelSelection: { v: 2,
              ref: { source: 'team_resource', teamId: team.id, resourceId: resource.id, expectedResourceRevision: resource.revision,
                deliveryMode: 'brokered', agentTargetKey: worker.agentTargetKey, modelId: offered.descriptor.id } } });
            expect(attach.snapshot.acceptedTeamCredentialBinding).toMatchObject({ expectedResourceRevision: resource.revision });
            if (uiAuthoring === true) {
              expect(metadata.sessionConfigOptionOverridesV1?.overrides.reasoning_effort?.value).toBe('low');
              expect(JSON.parse(environment.HAPPIER_SESSION_CONFIG_OPTION_OVERRIDES_JSON ?? 'null'))
                .toMatchObject({ overrides: { reasoning_effort: { value: 'low' } } });
            }
          }
          // Replace socket delivery only: the real Home presence owner admits
          // this process before its native runtime opens the Team broker.
          const presence = createSessionPublisherPresence();
          const publisherSocket = {};
          const registered = await presence.registerPublisher({ socket: publisherSocket,
            binding: { accountId: recipient.id, machineId: worker.machineId, sessionId },
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
          closePublisher = () => presence.closePublisher({ socket: publisherSocket });
          expect(registered, JSON.stringify(registered, (_key, value) => typeof value === 'bigint' ? String(value) : value))
            .toMatchObject({ status: 'registered' });
          // The resume regression ends at the real runner argument/launch
          // consumer above; the other journey owns native inference coverage.
          const observeNativeOpen = pendingRestart ? restartAttempt : surface === 'cli' && !resumeOnly;
          if (observeNativeOpen) {
            const response = await control.inject({ method: 'POST', url: '/session-started',
              headers: { 'x-happier-daemon-token': 'startup-token' },
              payload: { sessionId, metadata: createTestMetadata({ hostPid: os.pid, startedBy: 'daemon',
                happyHomeDir: configuration.happyHomeDir, path: directory }) } });
            expect(response.statusCode, JSON.stringify({ body: response.json(),
              readinessErrors: readinessErrors.map(error => String(error)) })).toBe(200);
          }
          if (!resumeOnly || pendingRestart && restartAttempt) {
          phase = `${surface}:native-plan`;
          // The OS adapter runs the external Agent in this test worker using
          // its admitted lease, not a daemon runner's private runtime source.
          // Consume its real parsed Session controls, not its process role.
          const plan = await new SessionHostBridge().createSessionRuntime(worker.agentId, {
            credentials, directory, happyHomeDir: worker.happyHomeDir,
            existingSessionId: launch.existingSessionId, sessionAttachFilePath: launch.sessionAttachFilePath,
            modelSelection: launch.modelSelection, resume: launch.resume,
            backendTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
          }, { pluginRuntimeRegistryLease: worker.lease, prepareTeamCredentialProviderBinding: async input => {
            sessionBrokerOpens.length = 0;
            let inferenceDialed = false;
            const runtime: DaemonMachineIrohRuntime = {
              available: true,
              endpoint: { endpointId: 'a'.repeat(64) },
              startAttemptAcceptor: unavailable,
              stopActiveTunnels: unavailable,
              stopAttemptAcceptor: unavailable,
              openTunnel: unavailable,
              openTransport: unavailable,
              shutdown: unavailable,
              async openHttpTunnel(transport) {
                // Native uses this Session's one Home open on the first stream.
                // Check the signed handshake and any extra opens before use.
                if (!inferenceDialed) {
                  expect(sessionBrokerOpens.map(open => open.kind), 'Home must admit the Session once before native dial')
                    .toEqual(['initial']);
                  const handshake = await transport.handshakeProvider?.();
                  expect(handshake).toMatchObject({ kind: 'provider_broker', authority: sessionBrokerOpens[0]?.authority });
                  expect(sessionBrokerOpens.map(open => open.kind)).toEqual(['initial']);
                  inferenceDialed = true;
                }
                return { localPort: carrierAddress.port, localCapability: 'synthetic-carrier-capability',
                  remoteEndpointId: 'b'.repeat(64), observedPath: 'relay', close: async () => {} };
              },
            };
            return await openDaemonSessionTeamCredentialProviderBinding({ ...input, agentId: worker.agentId,
              teamId: acceptedTeamId, deliveryMode }, {
              machineId: worker.machineId, accountId: recipient.id, serverId: configuration.activeServerId,
              credentials, serverHttpBaseUrl: origin, happyHomeDir: worker.happyHomeDir,
              controller: pluginReloadController, runtime,
              resolveTrustRoots: () => [{ keyId: 'broker-catalog', publicKey: Buffer.from(tweetnacl.sign.keyPair.fromSeed(routeSigningSeed).publicKey).toString('base64url') }],
            });
          } });
          const session = createNativeSessionClientTestPort(sessionId);
          phase = `${surface}:native-runtime`;
          const presentation = createCurrentSessionPresentationHost({ session, signal: lifetime.signal });
          const runtime = await plan.config.createSessionRuntime?.({ directory, metadata, machineId: worker.machineId,
            session, currentSessionPresentation: presentation.bindCurrentSession, transcriptSession: {}, messageBuffer: {},
            mcpServers: {}, permissionHandler: { cancelByPluginTurn: async () => undefined },
            getPermissionMode: () => 'safe-yolo', memoryRecallGuidanceEnabled: false } as never);
          if (!runtime) throw new Error('External runtime unavailable');
          if (uiAuthoring) {
            const resolved = resolveHostSessionRuntimeFactoryResult(runtime);
            const hookRuntime = (resolved.nativeRuntime ?? resolved.runtime) as HostSessionRuntimeHookRuntime;
            const runner = { pid: os.pid, processStartTimeMs: 1 };
            // Native catalog telemetry is an external Agent boundary. The Team
            // identity comes from the real accepted attach/native-open path.
            const snapshot = { currentModelId: offered.descriptor.id,
              models: [{ id: offered.descriptor.id, name: offered.descriptor.name }] };
            const publisher = createSessionRuntimeModelsPublisher({ agentId: worker.agentId,
              agentTargetKey: worker.agentTargetKey, runnerProcessIdentity: runner, session,
              initialActiveSelection: createSessionActiveModelSelection({ source: 'runtime_readback', runner,
                selection: { agentTargetKey: worker.agentTargetKey, providerConnectionId: null, modelId: offered.descriptor.id },
                teamCredentialModel: hookRuntime.readAppliedTeamCredentialModel?.() }),
              source: { read: () => snapshot, subscribe(listener) {
                listener(snapshot); return { dispose() {} };
              } } });
            try {
              await publisher.flush();
              const metadata = MetadataSchema.parse(session.getMetadataSnapshot());
              const disposition = resolveSessionModelSelectionDisposition({ agentId: worker.agentId,
                agentTargetKey: worker.agentTargetKey, metadata, sessionActive: true,
                currentRunnerProcessIdentity: runner });
              const route = resolveSessionRoutePresentation({ phase: 'running', selection: null,
                appliedSelection: disposition.activeRouteSelection ?? disposition.activeSelection,
                native: { label: 'Native', authSource: 'native', connectedCount: 0 },
                teamSources: [{ teamId: team.id, resourceId: resource.id, displayName: 'Shared source' }] });
              expect(route.applied).toMatchObject({ kind: 'team', teamId: team.id, resourceId: resource.id,
                deliveryMode: 'brokered', modelId: offered.descriptor.id, sourceLabel: 'Shared source' });
            } finally { publisher.dispose(); }
          }
          if (observeNativeOpen) {
            const current = trackedForPid(os.pid);
            const retained = worker.lease.registry.agentRuntimesByAgentId.get(worker.agentId)?.sessionRunnerFactoryBinding;
            if (!current || !retained || current.processStartTimeMs === undefined || !current.processCommandHash) {
              throw new Error('Missing current runner open authority');
            }
            expect(await recordTrackedRunnerAgentSessionOpenAttestation({ tracked: current, retainedAgent: retained,
              runner: { pid: os.pid, processStartTimeMs: current.processStartTimeMs, processCommandHash: current.processCommandHash },
              request: { kind: 'create', sessionId, cwd: directory }, providerSessionId: null,
              onRecorded: () => sessionChanges.notifySessionChanged(sessionId) })).not.toBeNull();
          }
          const operations = (runtime as Readonly<{ operations: Readonly<{
            sendTurnPrompt(text: string, input: Readonly<{ turnId: string; localId: string; userMessageSeq: number }>): Promise<void>;
            subscribeRuntimeEvents(listener: (event: unknown) => void): (() => void) | void;
            resetOrDisposeRuntime(): Promise<void>;
          }> }>).operations;
          const events: unknown[] = [];
          const unsubscribe = operations.subscribeRuntimeEvents(event => events.push(event));
          try {
            phase = `${surface}:native-prompt`;
            if (!pendingRestart) {
              await operations.sendTurnPrompt('TEAM_POOL_NATIVE_PROMPT', { turnId: 'team-turn', localId: 'team-input', userMessageSeq: 1 });
              expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', channel: 'assistant', text: 'TEAM_POOL_NATIVE_SENTINEL' }));
              answersObserved.push(surface);
            }
          } finally {
            phase = `${surface}:native-close`;
            unsubscribe?.();
            await operations.resetOrDisposeRuntime();
          }
          await expect(readFile(attachPath)).rejects.toMatchObject({ code: 'ENOENT' });
          }
          phase = `${surface}:webhook`;
          // The real waiter projects the Home-created settlement already held
          // by daemon custody; a handwritten success would discard that receipt.
          if (!observeNativeOpen) {
            const completed = trackedForPid(os.pid);
            const acceptWebhook = awaiters.get(keyForPid(os.pid));
            if (!completed || !acceptWebhook) throw new Error('Daemon webhook custody is unavailable');
            acceptWebhook(completed);
          }
        })();
        if (pendingRestart) {
          runner = runner.catch(async error => {
            runnerFailure = String(error);
            // This external-process adapter sequences the production host-loop
            // catch (runHostSessionRuntime): classify the actual binding error,
            // then publish through the real lifecycle and Home turn route.
            const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error, provider: worker.agentId });
            expect(issue, String(error)).toMatchObject({ source: 'team_credential', code: 'broker_unavailable' });
            startupFailures.push(issue);
            const lifecycle = createSessionTurnLifecycle({ agentId: worker.agentId, session: { sessionId,
              enqueueSessionTurnMutation: async mutation => {
                const response = await fetch(`${origin}/v1/sessions/${sessionId}/turns/mutations`, {
                  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${credentials.token}` },
                  body: JSON.stringify(mutation),
                });
                expect(response.status, await response.text()).toBe(200);
              } } });
            try { expect(await lifecycle.failTurn({ issue, allocateWhenIdle: true })).toBe(true); }
            finally { lifecycle.dispose(); }
            await closePublisher?.(); closePublisher = undefined;
            os.child?.stdin?.write('exit');
            await closeControlledRunner();
          });
          void runner.catch(() => undefined);
        } else void runner.catch(error => {
          runnerFailure = String(error);
          phase = `${surface}:runner-refused`;
          const timer = timeouts.get(keyForPid(os.pid)); if (timer) clearTimeout(timer);
          resolvers.get(keyForPid(os.pid))?.({ type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: String(error) });
        }); };
        os.runner = runControlledRunner;
        let lastDaemonRefusal: { errorCode: string; reason?: string } | undefined;
        const spawnSession = async (options: Parameters<typeof executeSpawnSessionRequest>[0]['options']) => {
          expect(options.machineId ?? worker.machineId).toBe(worker.machineId);
          prelaunchProjectionActive = true;
          // The control runtime supplies its local placement after RPC normalization.
          try {
            const result = await executeSpawnSessionRequest({
              options: { ...options, machineId: worker.machineId }, credentials, api, deviceLocalSecretStorage,
              activatePurposeBindings: worker.gateway!.purposeBindingOwner.activatePurposeBindings,
              activateSessionPurposeBindings: worker.gateway!.purposeBindingOwner.activateSessionPurposeBindings,
              connectedServicesMaterializationBaseDir: join(directory, 'connected-services'), connectedServiceRefreshCoordinator: null,
              connectedServiceQuotasCoordinator: null, connectedServiceRuntimeRegistry: { registerTarget() {} },
              trackedSessionsByKey: tracked, spawnAwaiterByKey: awaiters, spawnResultResolverByKey: resolvers, spawnWebhookTimeoutByKey: timeouts,
              spawnResourceCleanupByKey, sessionAttachCleanupByKey,
              resolveCanonicalTrackedSessionId: trackingKey => tracked.get(trackingKey)?.happySessionId ?? '',
              onChildExited: (...args) => {
                const task = onChildExited(...args).finally(() => sessionChanges.notifySessionChanged(sessionId));
                exitTasks.push(task);
                return task;
              },
              processEnv: { ...process.env, RUN_NATIVE_API_KEY: '', HAPPIER_HOME_DIR: worker.happyHomeDir },
              resolveProvidersFeatureEnabled: () => true,
              ...(ownPool ? {
                projectProviderModelsForAccount: createRuntimeProviderModelManagementServices({ machineId: worker.machineId,
                  happyHomeDir: worker.happyHomeDir, featureGate: { isEnabled: () => true }, modelSettingsMutation: unavailable,
                  acquireRuntimeLease: async () => ({ ...worker.lease, release: async () => {} }),
                  getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot }).projectModelsForAccount,
                resolveManagedPurposeBindingIntent: worker.gateway!.purposeBindingOwner.resolveBindingIntent,
                resolveManagedPurposeBindingIntentSelection: worker.gateway!.purposeBindingOwner.resolveBindingIntentSelection,
                managedProviderAccountAuthority: { readCredentials: async () => credentials,
                  connectedAccountsOwner: worker.gateway!.purposeBindingOwner,
                  operationAuthority: worker.gateway!.operationAuthority.forPurposeBindingOwner(worker.gateway!.purposeBindingOwner) },
              } : {}),
            });
            if (result.type === 'error') lastDaemonRefusal = { errorCode: result.errorCode,
              reason: result.errorDetail?.kind === 'launch_error' ? result.errorDetail.code : result.errorDetail?.kind };
            return result;
          } finally { prelaunchProjectionActive = false; }
        };
        const handler = createSpawnNewSessionLifecycleActionHandler({ serverId: configuration.activeServerId, spawnSession,
          stopSession: createStopSession({ trackedSessionsByKey: tracked }),
          awaitAgentSessionOpen: input => awaitTrackedRunnerAgentSessionOpen({
            ...input,
            getTrackedSessions: () => [...tracked.values()],
            subscribeChanges: listener => sessionChanges.subscribe(listener, input.sessionId),
            readStartupFailure: async () => {
              const session = await fetchSessionByIdCompat({ reason: 'session-control', token: credentials.token, sessionId: input.sessionId });
              return session?.latestTurnStatus === 'failed' ? session.lastRuntimeIssue ?? null : null;
            },
          }),
        });
        try {
          // Observe the logging boundary without replacing launch logic; a
          // cleanup refusal must not hide the original preparation diagnostic.
          const launchMessages: string[] = [];
          const startupDiagnostics = vi.spyOn(logger, 'debug').mockImplementation((...args) => {
            if (/source-dev|Using regular|tmux|Spawn process phase/iu.test(args[0])) launchMessages.push(args[0]);
            writeDebug(...args);
          });
          readReadinessFailures = () => startupDiagnostics.mock.calls.filter(([message]) =>
            message.startsWith('[DAEMON RUN] Canonical Session startup readiness failed'));
          readLaunchMessages = () => launchMessages;
          const launchPhases: unknown[] = [];
          const acceptedBindingLogs: unknown[] = [];
          vi.spyOn(logger, 'infoFile').mockImplementation((...args) => {
            if (args[0] === '[DAEMON RUN] Spawn preparation phase') launchPhases.push(args[1]);
            if (args[0] === '[DAEMON RUN] Team credential launch binding') acceptedBindingLogs.push(args[1]);
            writeInfo(...args);
          });
          readLaunchPhases = () => launchPhases;
          readAcceptedBindingLogs = () => acceptedBindingLogs;
          const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
            sessionSpawnDirectTargetTransport: createMachineSessionDirectTargetTransport({ machineId: worker.machineId, spawnLifecycleHandler: handler }) });
          const savedProfileStart = {
            creationKey: 'team-pool-profile',
            executionTarget: { serverId: configuration.activeServerId, machineId: worker.machineId },
            directory: { kind: 'path', path: directory },
            agentTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
            profileId,
            initialInput: { text: 'TEAM_POOL_NATIVE_PROMPT' },
          };
          const authoredSpawn = uiAuthoring === 'profile' ? savedProfileStart : uiAuthoring ? await (async () => {
            let authoring: Parameters<typeof useNewSessionAuthoringState>[0] = {
              automationDraft: DEFAULT_NEW_SESSION_AUTOMATION_DRAFT, automationFeatureEnabled: false,
              selectedMachineId: null, selectedMachine: null, targetServerId: null, selectedPath: directory, directoryKind: 'path',
              executionTarget: { kind: 'machine', target: { serverId: configuration.activeServerId, machineId: worker.machineId } },
              organizationPlacement: { folderId: null, tagIds: [] }, checkoutCreationDraft: null,
              promptStore: createNewSessionPromptStore('TEAM_POOL_NATIVE_PROMPT'), staticAgentId: null,
              backendTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
              agentTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
              transcriptStorage: 'persisted', wrapChatCodeBlocks: false, selectedProfileId: null, selectedSecretId: null,
              selectedSecretIdByProfileIdByEnvVarName: {}, getSessionOnlySecretValueEncByProfileIdByEnvVarName: () => ({}),
              resumeSessionId: '', permissionMode: 'default', modelSelection: { v: 1, updatedAt: 1,
                ref: { agentTargetKey: worker.agentTargetKey, providerConnectionId: null, modelId: offered.descriptor.id } },
              capabilitySelection: null, agentNewSessionOptions: null, settings: settingsParse({}),
              effectiveWindowsRemoteSessionLaunchMode: null, windowsRemoteSessionLaunchModeOverride: null,
              acpSessionModeId: null, sessionConfigOptionOverrides: {
                v: 1, updatedAt: 1, overrides: { reasoning_effort: { value: 'low', updatedAt: 1 } },
              }, automationRequestedByRoute: false,
              backendNewSessionOptionStateByTargetKey: {},
            };
            const hook = await renderHook(() => useNewSessionAuthoringState(authoring));
            try {
              // V2 Team selections intentionally have no V1 native/Provider
              // tuple. Keep the real authoring producer's Team-only shape.
              authoring = { ...authoring, modelSelection: null, teamCredentialBindings: [sessionModelSelectionV2TeamBindingIntent({
                v: 2, updatedAt: 1, ref: { source: 'team_resource', resourceId: offered.selection.resourceId,
                  teamId: offered.selection.teamId, expectedResourceRevision: offered.selection.expectedResourceRevision,
                  deliveryMode: offered.selection.deliveryMode, agentTargetKey: offered.selection.agentTargetKey,
                  modelId: offered.selection.modelId },
              })] };
              await hook.rerender();
              return projectSessionSpawnNewActionInputV2(buildSessionSpawnNewInputV2FromAuthoringDraft({ draft: hook.getCurrent().currentAuthoringDraft,
                creationKey: 'team-pool-ui', permissionMode: 'default', configurationUpdatedAtMs: 1,
                initialMessage: 'TEAM_POOL_NATIVE_PROMPT' }));
            } finally { await hook.unmount(); }
          })() : null;
          if (uiAuthoring === true) expect(authoredSpawn).toMatchObject({ teamCredentialBindings: [{
            v: 1, slot: { kind: 'provider_model' }, teamId: team.id, resourceId: resource.id,
            expectedResourceRevision: resource.revision, deliveryMode: 'brokered',
            providerModelSelection: { agentTargetKey: worker.agentTargetKey, modelId: offered.descriptor.id },
          }] });
          if (ownPool) {
            phase = 'own-pool:setup';
            const digests = { qualifiedServiceDigest: createQualifiedConnectedAccountServiceDigest(service),
              qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service, groupId: 'own-pool' }) };
            const ownAccount = { service, accountId: 'own-account' };
            const ownCredential = await db.serviceAccountToken.create({ data: { accountId: recipient.id,
              ...createServiceAccountTokenIdentityFields({ ref: ownAccount, authenticationModeId: 'manual' }),
              token: Buffer.from('synthetic-own-credential'), metadata: { v: 4, storage: 'stored_envelope_v1',
                credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', values: { scopes: [] } } } });
            const ownGroup = await db.connectedServiceAuthGroup.create({ data: { accountId: recipient.id, servicePluginId: service.pluginId,
              serviceLocalId: service.localId, ...digests, groupId: 'own-pool', policyJson: '{}' } });
            await db.connectedServiceAuthGroupMember.create({ data: { groupDbId: ownGroup.id, accountId: recipient.id, ...digests,
              credentialId: ownCredential.id, qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(ownAccount), priority: 0 } });
            const borrowedMember = await db.connectedServiceAuthGroupMember.create({ data: { groupDbId: ownGroup.id,
              accountId: recipient.id, ...digests, teamCredentialResourceId: resource.id, priority: 1 } });
            const makeActive = async (member: 'own' | 'borrowed') => { borrowedActive = member === 'borrowed'; await db.connectedServiceAuthGroup.update({ where: { id: ownGroup.id },
              data: { generation: { increment: 1 }, activeConnectedAccountId: member === 'own' ? 'own-account' : null,
                activeTeamCredentialMemberKey: member === 'own' ? null : borrowedMember.id } }); };
            const poolStart = { directory, machineId: worker.machineId, permissionMode: 'default' as const,
              agentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
              connectedServices: ownPoolServices,
              modelSelection: createPersonalSessionModelSelection(ownPoolChosenRef, 1) };
            /** The Home's record of the shared account this Session runs on. */
            const savedAccount = async () => (await db.sessionTeamCredentialBinding.findMany({ where: { sessionId } }))
              .map(row => ({ slotKind: row.slotKind, resourceId: row.resourceId }));
            const borrowed = [{ slotKind: 'provider_model:brokered', resourceId: resource.id }];
            const launchPool = async (start: Partial<SpawnSessionOptions> = {}) => {
              await closePublisher?.(); closePublisher = undefined;
              await closeControlledRunner(); await Promise.all(exitTasks); tracked.clear();
              runner = undefined; os.runner = runControlledRunner;
              const result = await spawnSession({ ...poolStart, ...(sessionId ? { existingSessionId: sessionId }
                : { sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'own-pool' }) }), ...start });
              await runner;
              return result;
            };
            const launched = async (start?: Partial<SpawnSessionOptions>) => {
              const result = await launchPool(start);
              expect(result, JSON.stringify({ result, runnerFailure })).toMatchObject({ type: 'success' });
            };

            phase = 'own-pool:start';
            await makeActive('borrowed');
            await launched();
            expect(await savedAccount()).toEqual(borrowed);
            expect(requests).toEqual([{ model: 'gpt-5.6-luna', input: 'TEAM_POOL_NATIVE_PROMPT' }]);

            phase = 'own-pool:reopen';
            await launched();
            expect(requests).toHaveLength(2);
            expect(await savedAccount()).toEqual(borrowed);

            phase = 'own-pool:own-account-again';
            await makeActive('own');
            await launched();
            expect(await savedAccount()).toEqual([]);
            expect(launchedOn).toEqual(['borrowed', 'borrowed', ownPool === 'gateway' ? 'gateway' : 'own account']);

            phase = 'own-pool:guest';
            // Another person's start runs under the pool owner's sign-in here. It decides nothing about the record.
            const guest: Partial<SpawnSessionOptions> = { requesterWorkAttributionV1: { serverId: configuration.activeServerId,
              accountId: custodian.id, machineId: worker.machineId, installationId: workerInstallationId } };
            await makeActive('borrowed');
            expect(await launchPool(guest)).toMatchObject({ type: 'error' });
            expect(await savedAccount()).toEqual([]);

            phase = 'own-pool:record-refused';
            // The share ends between the check and the write. The start says so and runs on no other account.
            const enable = (enabled: boolean) => db.teamCredentialResource.update({ where: { id: resource.id }, data: { enabled } });
            beforeSessionWrite = () => enable(false);
            const refused = await launchPool();
            expect(refused, JSON.stringify(refused)).toMatchObject({ type: 'error', errorDetail: {
              kind: 'session_creation_team_credential_refused', reason: 'disabled' } });
            expect(runner).toBeUndefined();
            expect(await savedAccount()).toEqual([]);
            beforeSessionWrite = undefined;
            await enable(true);

            phase = 'own-pool:borrowed-again';
            await launched();
            expect(await savedAccount()).toEqual(borrowed);
            await makeActive('own');
            await launchPool(guest);
            expect(await savedAccount()).toEqual(borrowed);

            phase = 'own-pool:direct-pick';
            // The person picked the shared account itself. A start never clears that record.
            const picked = await setSessionModel({ credentials, idOrPrefix: sessionId!, teamCredentialModel: {
              kind: 'team_credential_provider_model', teamId: team.id, resourceId: resource.id,
              expectedResourceRevision: resource.revision, deliveryMode: 'brokered', agentTargetKey: worker.agentTargetKey,
              modelId: offered.descriptor.id } });
            // A Session that still counts as running takes the pick at its next start.
            expect(picked, JSON.stringify(picked)).toMatchObject({ status: expect.stringMatching(/^(intent_updated|restart_required)$/) });
            expect(await savedAccount()).toEqual(borrowed);
            ownPoolChoice = false;
            await launched({ modelSelection: undefined });
            ownPoolChoice = true;
            expect(await savedAccount()).toEqual(borrowed);

            phase = 'own-pool:pool-again';
            await db.session.update({ where: { id: sessionId }, data: { active: false } });
            const chosen = await setSessionModel({ credentials, idOrPrefix: sessionId!, modelSelection: poolStart.modelSelection.ref });
            expect(await savedAccount(), JSON.stringify(chosen)).toEqual([]);
            // A reopen sends the saved choice again.
            const reopened = { modelSelection: { ...poolStart.modelSelection, updatedAt: Date.now() } };
            await makeActive('borrowed');
            await launched(reopened);
            expect(await savedAccount()).toEqual(borrowed);

            phase = 'own-pool:share-ended';
            await enable(false);
            // The record of the last start holds nothing up once one of the person's own accounts is active.
            await makeActive('own');
            await launched(reopened);
            expect(await savedAccount()).toEqual([]);
            await makeActive('borrowed');
            const asked = requests.length;
            const ended = await launchPool(reopened);
            expect(ended, JSON.stringify(ended)).toMatchObject({ type: 'error', errorDetail: {
              kind: 'session_creation_team_credential_refused', reason: 'access_removed' } });
            expect(runner).toBeUndefined();
            expect(requests).toHaveLength(asked);
            return;
          }
          if (preRunnerRefusalOnly) {
            // Enter at the admitted daemon request. Home must produce the row
            // and its accepted Team binding before the OS refuses launch.
            os.refuseStart = true;
            try {
              const refused = await spawnSession({ directory, machineId: worker.machineId,
                sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'team-pool-cold-refusal' }),
                connectedServices: { v: 2, bindingsByServiceId: { [`${service.pluginId}/${service.localId}`]: {
                  source: 'team_resource', resourceId: resource.id, deliveryMode: 'brokered' } } },
                agentTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
                permissionMode: 'default', modelSelection: { v: 1, updatedAt: 1,
                  ref: { agentTargetKey: worker.agentTargetKey, providerConnectionId: null, modelId: offered.descriptor.id } },
                teamCredentialBindings: [sessionModelSelectionV2TeamBindingIntent({ v: 2, updatedAt: 1,
                  ref: { source: 'team_resource', resourceId: offered.selection.resourceId,
                    teamId: offered.selection.teamId, expectedResourceRevision: offered.selection.expectedResourceRevision,
                    deliveryMode: offered.selection.deliveryMode, agentTargetKey: offered.selection.agentTargetKey,
                    modelId: offered.selection.modelId } })],
              });
              expect(refused, JSON.stringify(refused)).toMatchObject({ type: 'error', errorCode: 'SPAWN_FAILED' });
              expect(runner).toBeUndefined();
              const rows = await db.session.findMany({ where: { accountId: recipient.id } });
              expect(rows, JSON.stringify(refused)).toHaveLength(1);
              const retained = rows[0]!;
              expect(retained.latestTurnStatus).toBe('failed');
              expect(await db.sessionTeamCredentialBinding.findMany({ where: { sessionId: retained.id } }))
                .toEqual(expect.arrayContaining([expect.objectContaining({ slotKind: 'provider_model:brokered',
                  resourceId: resource.id, resourceRevision: resource.revision })]));
              expect(JSON.parse(retained.lastRuntimeIssue ?? 'null')).toMatchObject({
                code: 'agent_session_error', source: 'agent_session_error', sanitizedPreview: expect.any(String),
                failureCause: { providerErrorCode: 'EACCES' },
              });
              const cold = await fetchSessionByIdCompat({ token: credentials.token, sessionId: retained.id, reason: 'session-control' });
              expect(cold?.lastRuntimeIssue).toMatchObject({ code: 'agent_session_error', source: 'agent_session_error',
                failureCause: { providerErrorCode: 'EACCES' } });
              expect(cold?.lastRuntimeIssue?.usageLimit).toBeUndefined();
              expect(await db.sessionTurn.findMany({ where: { sessionId: retained.id }, select: { status: true } }))
                .toContainEqual({ status: 'failed' });
              return;
            } finally { os.refuseStart = false; }
          }
          const start = () => createActionExecutor(deps).execute('session.spawn_new', authoredSpawn ?? {
            creationKey: `team-pool-${surface}${startupOutcome ? `-${startupOutcome}` : ''}`, executionTarget: { serverId: configuration.activeServerId, machineId: worker.machineId },
            directory: { kind: 'path', path: directory }, agentTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
            permissionMode: 'default', modelSelection: { v: 1, updatedAt: 1,
              ref: { agentTargetKey: worker.agentTargetKey, providerConnectionId: null, modelId: 'gpt-5.6-luna' } },
            connectedServices: { v: 2, bindingsByServiceId: { [`${service.pluginId}/${service.localId}`]: {
              source: 'team_resource', resourceId: resource.id, deliveryMode: 'brokered' } } },
            ...(pendingRestart ? {} : { initialInput: { text: 'TEAM_POOL_NATIVE_PROMPT' } }),
          }, { surface, authority: 'present_user', actionCaller: { kind: 'host' } });
          if (surface === 'cli' && !resumeOnly) {
            // Missing native tooling is a definite pre-runner refusal. Its
            // creation key must remain usable after the person installs it.
            const uninstalledCli = `${nativeCli}.uninstalled`;
            await rename(nativeCli, uninstalledCli);
            try {
              const refused = await start();
              expect(await db.session.findMany({ where: { accountId: recipient.id }, select: { id: true } })).toEqual([]);
              expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'agent_cli_not_ready',
                details: { type: 'error', code: 'agent_cli_not_ready', agentId: worker.agentId, retryable: false } });
              expect(runner).toBeUndefined();
            } finally {
              await rename(uninstalledCli, nativeCli);
            }
          }
          let refusedSessionId: string | undefined;
          if (surface === 'cli' && !resumeOnly) {
            // The real daemon has committed its Team-bound row before the OS
            // refuses process creation. Repeating that refusal must stay typed;
            // once the OS permits launch, the SAME creation key must run it.
            os.refuseStart = true;
            try {
              for (const attempt of [1, 2]) {
                lastDaemonRefusal = undefined;
                const refused = await start();
                expect(refused, JSON.stringify({ attempt, refused, lastDaemonRefusal })).toMatchObject({ ok: false, errorCode: 'spawn_failed',
                  details: { type: 'error', code: 'spawn_failed', launchError: { code: 'EACCES' } } });
                const rows = await db.session.findMany({ where: { accountId: recipient.id },
                  select: { id: true, active: true, runtimeActivityRevision: true } });
                expect(rows).toEqual([{ id: expect.any(String), active: false, runtimeActivityRevision: 0n }]);
                refusedSessionId ??= rows[0]!.id;
                expect(rows[0]!.id).toBe(refusedSessionId);
                expect(await db.sessionPendingMessage.count()).toBe(0);
                expect(runner).toBeUndefined();
                // Post-commit preparation cleanup uses this same archive
                // owner. Exercise retry both from the retained row and after
                // its ordinary archival, without editing lifecycle facts.
                await archiveSessionOnceInactive({ token: credentials.token, sessionId: refusedSessionId });
                expect((await db.session.findUniqueOrThrow({ where: { id: refusedSessionId } })).archivedAt)
                  .toBeInstanceOf(Date);
              }
            } finally { os.refuseStart = false; }
          }
          if (surface === 'cli' && resumeOnly && !startupOutcome) {
            // H36: the real Home catalog projects a disabled Team resource.
            // Its refusal must survive ordinary CLI Action adapters, without
            // falling back to the deliberately signed-out native Agent.
            await db.teamCredentialResource.update({ where: { id: resource.id }, data: { enabled: false } });
            const nativeBefore = requests.length;
            const processesBefore = os.observed.length;
            try {
              const refused = await start();
              expect(refused, JSON.stringify(refused)).toMatchObject({
                ok: false, errorCode: 'spawn_failed',
                details: { type: 'error', code: 'spawn_failed', launchError: { code: 'resource_unavailable' } },
              });
              expect(requests).toHaveLength(nativeBefore);
              expect(os.observed).toHaveLength(processesBefore);
              expect(await db.session.count({ where: { accountId: recipient.id } })).toBe(0);
              expect(await db.sessionPendingMessage.count()).toBe(0);
            } finally {
              await db.teamCredentialResource.update({ where: { id: resource.id }, data: { enabled: true } });
            }
          }
          const result = await start();
          expect(prelaunchExecutionMachineIds.length, JSON.stringify(result)).toBeGreaterThan(0);
          for (const executionMachineId of prelaunchExecutionMachineIds) expect(executionMachineId).toBe(worker.machineId);
          expect(runner, JSON.stringify({ result, diagnostics: startupDiagnostics.mock.calls.filter(([message]) =>
            /failed|refused|cleanup/iu.test(message)) })).toBeDefined();
          await expect(runner, JSON.stringify({ result, preparationFailures: startupDiagnostics.mock.calls.filter(([message]) =>
            message === '[DAEMON RUN] Session spawn failed after startup preparation') })).resolves.toBeUndefined();
          if (startupOutcome) {
            if (startupOutcome === 'acknowledged') {
              expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
              expect(trackedForPid(os.pid)?.agentRuntimeDaemonServiceCapabilityHash).toEqual(expect.any(String));
            } else {
              expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'spawn_failed',
                details: {
                  type: 'error', code: 'spawn_failed', launchError: { code: 'CHILD_EXITED_BEFORE_WEBHOOK',
                    childExit: { code: 1, signal: null,
                      cause: { kind: 'module_not_found', specifierBasename: 'startcanary-h48-missing-package' },
                      stderrHead: expect.stringContaining('ERR_MODULE_NOT_FOUND'),
                    },
                  },
                },
              });
              await Promise.all(exitTasks);
              expect(tracked.size).toBe(0);
              expect(spawnResourceCleanupByKey.size).toBe(0);
              expect(sessionAttachCleanupByKey.size).toBe(0);
              expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(0);
            }
            expect(awaiters.size).toBe(0);
            expect(resolvers.size).toBe(0);
            expect(timeouts.size).toBe(0);
            continue;
          }
          expect(result, JSON.stringify({ result, preparationFailures: startupDiagnostics.mock.calls.filter(([message]) =>
            message === '[DAEMON RUN] Session spawn failed after startup preparation') })).toMatchObject({ ok: true,
              result: { type: 'success', ...(pendingRestart ? {} : { initialInput: { status: 'accepted' } }) } });
          expect(readAcceptedBindingLogs()).toContainEqual(expect.objectContaining({ stage: 'session_commit',
            code: 'accepted_brokered_provider_model', sessionId, resourceId: resource.id, teamId: team.id }));
          if (refusedSessionId) expect(sessionId).toBe(refusedSessionId);
          expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { active: true, archivedAt: true } }))
            .toEqual({ active: true, archivedAt: null });
          expect(await db.sessionPendingMessage.count({ where: { sessionId, status: 'queued' } })).toBe(pendingRestart ? 0 : 1);
          expect(await db.session.count({ where: { accountId: recipient.id } })).toBe(completedIngresses.length + 1);
          expect(requests.slice(requestStart)).toEqual(resumeOnly ? [] : [{
            model: 'gpt-5.6-luna', input: 'TEAM_POOL_NATIVE_PROMPT',
            ...(uiAuthoring === true ? { reasoning_effort: 'low' } : {}),
          }]);
          expect(await db.sessionTeamCredentialBinding.findMany({ where: { sessionId } })).toEqual(expect.arrayContaining([
            expect.objectContaining({ slotKind: 'provider_model:brokered', resourceId: resource.id, resourceRevision: resource.revision }),
          ]));
          if (surface === 'cli') {
            await closePublisher?.(); closePublisher = undefined;
            await closeControlledRunner();
            await Promise.all(exitTasks);
            // A Session which really ran keeps normal rejoin/Resume behavior.
            // Leave an OS refusal armed so an accidental relaunch is visible.
            os.runner = () => { throw new Error('Stopped Session unexpectedly relaunched'); };
            os.refuseStart = true;
            try {
              expect(await start()).toMatchObject({ ok: true,
                result: { type: 'success', disposition: 'rejoined', sessionId } });
              expect(await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { active: true } }))
                .toEqual({ active: false });
            } finally { os.runner = null; os.refuseStart = false; }
            phase = `${surface}:normal-retained-resume`;
            // A replacement daemon has no old process custody, just Home's
            // retained Session. Use the real resume producer/contract and the
            // custom Agent identity that its client must carry (no birth fields).
            tracked.clear();
            runner = undefined;
            os.runner = runControlledRunner;
            if (pendingRestart) {
              phase = 'guest-restart:accepted-input';
              await db.machine.update({ where: { id: worker.machineId }, data: {
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
                operationProtocolCapabilitiesRevision: { increment: 1 },
              } });
              const localId = crypto.randomUUID();
              const sent = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/pending`, payload: {
                localId, targetMachineId: worker.machineId, requestedAction: { v: 1, kind: 'send_now' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'TEAM_POOL_RESTART_PROMPT' } } },
              } });
              expect(sent.statusCode, sent.body).toBe(200);
              const accepted = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
              expect(accepted).toMatchObject({ pendingCount: 1, pendingActivationStatus: 'waiting', pendingActivationRequestId: localId });
              const retained = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
              expect(retained.inputAdmissionReceipt).toMatchObject({ actorAccountId: recipient.id,
                admittedTarget: { accountId: recipient.id, machineId: worker.machineId, sessionId } });
              let lastSpawnResult: Awaited<ReturnType<typeof executeSpawnSessionRequest>> | undefined;
              const activation = () => activatePendingInactiveSession({ credentials, machineId: worker.machineId, sessionId,
                requestId: localId, pendingVersion: accepted.pendingVersion, spawnSessionForInternalResume: async options => {
                  lastSpawnResult = await spawnSession(options);
                  return lastSpawnResult;
                } });
              phase = 'guest-restart:source-broker-offline';
              brokerOnline = false;
              try {
                expect(await activation(), JSON.stringify(lastSpawnResult)).toEqual({ status: 'not-needed', reason: 'spawn-retryable' });
                expect(lastSpawnResult).toMatchObject({ type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED',
                  errorDetail: { kind: 'launch_error', code: 'broker_unavailable' } });
                expect(runner).toBeUndefined();
              } finally { brokerOnline = true; }
              expect(await db.session.findUniqueOrThrow({ where: { id: sessionId } })).toMatchObject({
                pendingCount: 1, pendingActivationStatus: 'waiting', pendingActivationRequestId: localId,
              });
              restartAttempt = true;
              phase = 'guest-restart:broker-unavailable';
              // Pending wake accepts real runner readiness. Native binding then
              // fails in the runner, leaving the accepted input under Home custody.
              expect(await activation()).toEqual({ status: 'activated' });
              await expect(runner).resolves.toBeUndefined();
              await Promise.all(exitTasks);
              expect(startupFailures).toHaveLength(1);
              expect((await fetchSessionByIdCompat({ token: credentials.token, sessionId, reason: 'session-control' }))?.lastRuntimeIssue)
                .toMatchObject({ source: 'team_credential', code: 'broker_unavailable' });
              expect(await db.session.findUniqueOrThrow({ where: { id: sessionId } })).toMatchObject({
                pendingCount: 1, pendingActivationStatus: 'waiting', pendingActivationRequestId: localId,
                pendingActivationRequestedAt: accepted.pendingActivationRequestedAt,
              });
              expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { id: retained.id } })).toEqual(retained);
              const resumeHandlers: RpcHandlerMap = new Map();
              registerPrivateSpawnSessionRpcHandlers({
                rpcHandlerManager: { registerHandler: (method, handler) => { resumeHandlers.set(method, handler); } },
                spawnLifecycleHandler: handler,
              });
              const resumeDeps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
                serverId: configuration.activeServerId, machineActionDirectTargetTransport: { machineId: worker.machineId,
                  invoke: async (method, request, options) => {
                    expect(method).toBe(PRIVATE_SPAWN_SESSION_RPC_METHODS.providerSafe);
                    const resumeHandler = resumeHandlers.get(method);
                    if (!resumeHandler) throw new Error(`Unregistered resume RPC ${method}`);
                    return await resumeHandler(request, options);
                  } } });
              const resume = () => createActionExecutor(resumeDeps).execute('session.open', {
                sessionId, serverId: configuration.activeServerId, intent: 'resume',
              }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, signal: lifetime.signal });
              os.runner = runControlledRunner;
              // The public Resume waits for native open. The exact late broker
              // refusal must remain visible without consuming the accepted input.
              const offlineResume = await resume();
              expect(offlineResume, JSON.stringify(offlineResume)).toMatchObject({ ok: false, errorCode: 'broker_unavailable',
                details: { errorDetail: { kind: 'launch_error', code: 'broker_unavailable' } },
                failureCause: { errorCode: 'initiator_endpoint_missing' } });
              await expect(runner).resolves.toBeUndefined();
              await Promise.all(exitTasks);
              expect(startupFailures).toHaveLength(2);
              expect(await db.session.findUniqueOrThrow({ where: { id: sessionId } })).toMatchObject({
                pendingCount: 1, pendingActivationStatus: 'waiting', pendingActivationRequestId: localId,
              });
              phase = 'guest-restart:republished';
              await db.machine.update({ where: { id: worker.machineId }, data: {
                operationProtocolCapabilities: workerCapabilities, operationProtocolCapabilitiesRevision: { increment: 1 },
              } });
              os.runner = runControlledRunner;
              const recoveredResume = await resume();
              expect(recoveredResume, JSON.stringify(recoveredResume)).toMatchObject({ ok: true, result: { ok: true, status: 'opened', sessionId } });
              expect(runner).toBeDefined();
              await expect(runner).resolves.toBeUndefined();
              // Verify the successful Action came from the replacement runner's
              // own process-correlated native-open attestation.
              expect(await awaitTrackedRunnerAgentSessionOpen({ subscribeChanges: listener => sessionChanges.subscribe(listener), sessionId, timeoutMs: null, signal: lifetime.signal,
                getTrackedSessions: () => [...tracked.values()] })).toMatchObject({ status: 'opened' });
              expect(startupFailures).toHaveLength(2);
              const reopened = await app.inject({ method: 'POST', url: PROVIDER_BROKER_OPEN_HTTP_PATH_V1, payload: {
                v: 1, resourceId: resource.id, expectedResourceRevision: resource.revision,
                initiatorMachineId: worker.machineId, consumer: { kind: 'session', sessionId },
                application: offered.application, modelId: offered.descriptor.id, sourceRevision: offered.sourceRevision,
              } });
              expect(ProviderBrokerOpenResponseV1Schema.parse(reopened.json())).toMatchObject({ ok: true });
              expect(await db.sessionPendingMessage.findMany({ where: { sessionId } })).toEqual([retained]);
              expect(await db.session.count({ where: { accountId: recipient.id } })).toBe(1);
              completedIngresses.push(surface);
              continue;
            }
            const resume = SpawnDaemonSessionRequestSchema.parse(buildMachineResumeRequest({ directory,
              agentTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
              // This external-Agent OS adapter does not publish host startup
              // metadata; the client retains the actual last-admitted model.
              modelSelection: retainedModelSelection,
            }, sessionId));
            const resumed = await spawnSession({ directory: resume.directory, existingSessionId: resume.sessionId,
              agentTarget: resume.agentTarget, modelSelection: resume.modelSelection });
            expect(resumed, JSON.stringify({ resumed, preparationFailures: startupDiagnostics.mock.calls.filter(([message]) =>
              message === '[DAEMON RUN] Session spawn failed after startup preparation') })).toMatchObject({ type: 'success', sessionId });
            expect(runner).toBeDefined();
            await expect(runner).resolves.toBeUndefined();
            expect(trackedForPid(os.pid)?.spawnOptions?.teamCredentialBindings).toContainEqual(expect.objectContaining({
              resourceId: resource.id, teamId: team.id, deliveryMode: 'brokered',
            }));
            expect(requests.slice(requestStart)).toEqual(resumeOnly ? [] : [
              { model: 'gpt-5.6-luna', input: 'TEAM_POOL_NATIVE_PROMPT' },
              { model: 'gpt-5.6-luna', input: 'TEAM_POOL_NATIVE_PROMPT' },
            ]);
          }
          if (uiAuthoring === 'profile') {
            phase = 'profile:team-access-removed';
            await db.teamMembership.delete({ where: { id: membership.id } });
            const processesBefore = os.observed.length;
            const refused = await createActionExecutor(deps).execute('session.spawn_new', {
              ...savedProfileStart,
              creationKey: 'team-pool-profile-after-team-removal',
            }, { surface, authority: 'present_user', actionCaller: { kind: 'host' } });
            expect(refused, JSON.stringify(refused)).toMatchObject({
              ok: false, errorCode: 'session_team_credential_binding_rejected',
              details: { type: 'error', code: 'session_team_credential_binding_rejected', reason: 'access_removed' },
            });
            expect(os.observed).toHaveLength(processesBefore);
            expect(await db.session.count({ where: { accountId: recipient.id } })).toBe(1);
          }
          completedIngresses.push(surface);
        } finally { lifetime.abort(); for (const timer of timeouts.values()) clearTimeout(timer); await control.close(); await closePublisher?.(); await closeControlledRunner(); await Promise.all(exitTasks); }
        }
        }
      });
    } finally {
      await app.close(); await new Promise<void>(resolve => carrier.close(() => resolve()));
      await releaseSource?.();
      await source.controller.shutdown(); source.disposeCredentialBoundary();
      // The daemon singleton belongs to the suite; shutting it down for the
      // catalog case prevents the next independent launch case from running.
      await worker.lease.release(); worker.gateway?.disposeCredentialBoundary();
      env.restore(); launchEnv.restore(); reloadConfiguration(); await rm(directory, { recursive: true, force: true });
    }
  });
  it('persists a committed pre-runner refusal without reset data for a fresh Session reader',
    ({ onTestFailed }) => runJourney(false, onTestFailed, false, false, undefined, false, true));
  it('settles pre-created brokered Team startup through the real control webhook',
    ({ onTestFailed }) => runJourney(false, onTestFailed, true, false, ['exited', 'acknowledged', 'misbound']));
  it('runs a person\'s own pool on the shared account active in it, at a start and at every reopen',
    ({ onTestFailed }) => runJourney(false, onTestFailed, false, false, undefined, false, false, 'direct'));
  it('runs a person\'s own gateway on the shared account active in its pool, at a start and at every reopen',
    ({ onTestFailed }) => runJourney(false, onTestFailed, false, false, undefined, false, false, 'gateway'));
  it('opens the offered source catalog revision through the real Home broker route and source runtime',
    ({ onTestFailed }) => runJourney(true, onTestFailed));
  it('runs gpt-5.6-luna with an answer distinct from its prompt through recipient confirmation, CLI/RPC ingress and protected attach',
    ({ onTestFailed }) => runJourney(false, onTestFailed));
  it('resumes a retained Team Session through normal resume admission, runner argv and the real Session launch contract',
    ({ onTestFailed }) => runJourney(false, onTestFailed, true));
  it('retains one accepted grantee input across a guest endpoint withdrawal and resumes it after republication',
    ({ onTestFailed }) => runJourney(false, onTestFailed, true, false, undefined, true));
  it('preserves the UI-authored Team model and effort through daemon spawn, Session metadata and brokered inference',
    ({ onTestFailed }) => runJourney(false, onTestFailed, false, true));
  it('starts from a saved Profile while entitled and refuses a fresh Start after Team access is removed',
    ({ onTestFailed }) => runJourney(false, onTestFailed, false, 'profile'));
});
