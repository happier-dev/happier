import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnectedServiceCredentialApi } from '@/api/client/connectedServiceCredentialApi';
import { expect, onTestFinished } from 'vitest';
import { readStoredCredentialsForServerId, writeCredentialsTokenOnly, writeStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { AgentRuntimeDaemonServiceRequestV1Schema, AgentRuntimeDaemonServiceResponseV1Schema, type AgentRuntimeDaemonServiceRequestV1, type AgentRuntimeDaemonServiceResponseV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { closeDaemonControlHttpDispatcher } from '@/daemon/controlHttp';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import type { MachineRpcLifecycleRegistration } from '@/api/machine/rpcHandlers';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { createRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/createRequesterSessionRuntimeContext';
import type { TrackedSession } from '@/daemon/types';
import type { AgentSessionRunnerBindingV1 } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import type { PluginReloadController } from '@/plugins/runtime/reload/controller';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createRequesterSessionCredentialCustody, createRequesterSessionRuntimeContextResolver, releaseUnretainedRequesterSessionRuntimeContext,
  resolveRequesterSessionBootstrapFromCustody, type RequesterSessionRuntimeContext, type ResolveRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { startDaemonSessionControlRuntime } from '@/daemon/startup/startDaemonSessionControlRuntime';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { createOnHappySessionWebhook } from '@/daemon/sessions/onHappySessionWebhook';
import { createSkillStore } from '@/prompts/skills/store/skillStore';
import { createInstalledProjectAgentLaunchFixture } from './installedProjectAgentLaunchFixture';
import { legacyPidSessionTrackingKey, type SessionTrackingKey, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';

type InstalledProjectAgentLaunchFixture = Awaited<ReturnType<typeof createInstalledProjectAgentLaunchFixture>>;
type InstalledProjectAgentDaemonFixtureOwners = Readonly<{
  signal: AbortSignal;
  cwd: string;
  dispatch(operation: AgentRuntimeDaemonServiceRequestV1['operation'], executionRunSnapshotId?: string,
    /** The turn's own request, which ends when the turn is stopped or its Session process goes away. */
    callerSignal?: AbortSignal): Promise<AgentRuntimeDaemonServiceResponseV1>;
  operationBase(invocationId?: string): { invocationId: string; requestId: string };
  sessionId: string;
  retainedAgent: AgentSessionRunnerBindingV1;
  requester: RequesterSessionRuntimeContext;
  runner: Readonly<{ pid: number; processStartTimeMs: number; processCommandHash: string; snapshotIdentity: string }>;
  tracked: TrackedSession;
  plugin: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>>;
  trackedSessionsByKey: TrackedSessionMap;
  connectedServiceRuntimeRegistry: ConnectedServiceRuntimeRegistry;
  spawnAwaiterByKey: Map<SessionTrackingKey, (tracked: TrackedSession) => void>;
  daemon: Awaited<ReturnType<typeof startDaemonSessionControlRuntime>>;
  restartDaemonControl(whileStopped?: () => void): Promise<Awaited<ReturnType<typeof startDaemonSessionControlRuntime>>>;
  sessionsRoleFamily: MachineRpcLifecycleRegistration['sessionsRoleFamily'];
  resolveRequesterRuntime: ResolveRequesterSessionRuntimeContext;
  readRequesterRecoveryStage(): string;
  replaceRequesterRuntime(): Promise<RequesterSessionRuntimeContext>;
}>;
/** Named so declaration emit references the composed owners instead of
 * serializing their inferred shapes. */
export type InstalledProjectAgentDaemonFixture = Omit<InstalledProjectAgentLaunchFixture, keyof InstalledProjectAgentDaemonFixtureOwners>
  & InstalledProjectAgentDaemonFixtureOwners;

export async function createInstalledProjectAgentDaemonFixture(readControl: () => Parameters<typeof startDaemonControlServer>[0] | null, bundledAgentId?: string, unassociated = false,
  authoredPlugin?: Parameters<typeof createAuthoredAdmittedPluginRuntimeFixture>[0]['plugins'][number],
  controller?: PluginReloadController,
  requesterOptions?: Partial<Pick<Parameters<typeof startDaemonSessionControlRuntime>[0], 'resolveQualifiedConnectedAccountV4Support'>>
  & { reattachedFromDiskMarker?: true }
    & Partial<Pick<Parameters<typeof startDaemonSessionControlRuntime>[0], 'resolveCurrentMachineExecutionOriginContext' | 'resolveSessionSpawnDirectTargetTransport' | 'processEnv' | 'openTeamCredentialProviderBinding' | 'liveStreamCaptureRegistry' | 'onComputerRoutesReady' | 'admissionDrain' | 'isShuttingDown' | 'isWaitingForAccountKey' | 'isAccountKeyReceived' | 'onMachineAccessLossReceiverReady'>>
    & Partial<Pick<Parameters<typeof startDaemonSessionControlRuntime>[0], 'credentials' | 'externalActionAccountId' | 'requesterSessionCustodyServerId' | 'activatePurposeBindings' | 'agentIsolation' | 'managedProviderOperationAuthority'
      | 'releaseSessionOwnedNativeBindings' | 'getApiMachineForSessions' | 'onLocalServicesRoutesReady' | 'resolveServerFeaturesSnapshot' | 'currentMachineHost' | 'externalSessionHostOperationOwner' | 'runtimeActionExecute' | 'projectProviderModelsForAccount' | 'pluginChangeService'>>
    & Pick<NonNullable<Parameters<typeof createInstalledProjectAgentLaunchFixture>[0]>, 'machineAccess' | 'accountActionCredentials' | 'accountActionEncryptionMode' | 'serverId' | 'serverUrl' | 'homeServerIdentityId' | 'accountSettings' | 'machineRpcMethods' | 'agentIsolationEnabled' | 'mcpCatalog' | 'homeFeatures' | 'readAdditionalHttpResponse' | 'additionalAccountCredentials' | 'beforeEnvironmentProduction'>
    & { additionalPluginIds?: readonly string[]; requesterCredentials?: StoredCredentials;
      freshRequesterCustody?: true; useInstalledConnectedServiceCredentialApi?: true;
      unassociatedDirectoryName?: string;
      /** The sign-in this installation itself holds, when that isn't the person's own. */
      installedSignIn?: (installationId: string) => StoredCredentials | Promise<StoredCredentials>;
      getOrCreateSession?: Parameters<typeof startDaemonSessionControlRuntime>[0]['api']['getOrCreateSession'];
      /** Authored runtime options, such as the Machine origin a daemon-placed Action needs. */
      pluginRuntimeOptions?: Parameters<typeof createAuthoredAdmittedPluginRuntimeFixture>[0]['runtimeOptions']; ordinaryAccountSession?: boolean; ordinaryAccountSessionId?: string; retainIncompleteRequesterCustody?: boolean;
      /** Process-census boundary authors the runner before tracked authority is constructed. */
      runnerIdentity?: (happyHomeDir: string) => InstalledProjectAgentDaemonFixtureOwners['runner'];
    }): Promise<InstalledProjectAgentDaemonFixture> {
  let daemonCredentials = requesterOptions?.credentials ?? { token: 'custodian-token', encryption: null };
  const serverId = requesterOptions?.serverId ?? 'session-home';
  const serverUrl = requesterOptions?.serverUrl ?? 'https://session-home.test';
  // This Home fixture owns original admission; normal fixtures retain its
  // actual held identity rather than relying on later legacy recovery to invent birth.
  const fixtureHome = requesterOptions?.homeServerIdentityId
    ?? (await requesterOptions?.resolveCurrentMachineExecutionOriginContext?.())?.serverIdentityId
    ?? 'srv_installed_project_fixture';
  const birth = requesterOptions?.retainIncompleteRequesterCustody ? {} : {
    homeServerIdentityId: fixtureHome, boundSessionId: 'project-session',
  };
  const accountActionCredentials = requesterOptions?.accountActionCredentials ?? { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester',
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
  // The Machine client asks the daemon for the requester's sign-in only once a handler runs.
  const withSessionAccountContext: NonNullable<Parameters<typeof createInstalledProjectAgentLaunchFixture>[0]>['withSessionAccountContext'] =
    (...args) => daemon.withSessionAccountContext(...args);
  const fixture = await createInstalledProjectAgentLaunchFixture(unassociated
    ? { prepareProject: false, serverId, serverUrl, ...birth, requesterCredentials: requesterOptions?.requesterCredentials, machineAccess: requesterOptions?.machineAccess,
      accountActionEncryptionMode: requesterOptions?.accountActionEncryptionMode,
      accountSettings: requesterOptions?.accountSettings, agentIsolationEnabled: requesterOptions?.agentIsolationEnabled,
      mcpCatalog: requesterOptions?.mcpCatalog,
      homeFeatures: requesterOptions?.homeFeatures, withSessionAccountContext,
      readAdditionalHttpResponse: requesterOptions?.readAdditionalHttpResponse,
      additionalAccountCredentials: requesterOptions?.additionalAccountCredentials,
      installedCredentials: requesterOptions?.credentials,
      beforeEnvironmentProduction: requesterOptions?.beforeEnvironmentProduction,
      machineRpcMethods: requesterOptions?.machineRpcMethods, agentIsolation: requesterOptions?.agentIsolation,
      resolveCurrentMachineExecutionOriginContext: requesterOptions?.resolveCurrentMachineExecutionOriginContext,
      ...(requesterOptions?.ordinaryAccountSession ? { accountActionCredentials, ownAccountMachine: true } : {}) }
    : { serverId, serverUrl, ...birth, accountActionCredentials, ownAccountMachine: requesterOptions?.ordinaryAccountSession, machineAccess: requesterOptions?.machineAccess,
      accountActionEncryptionMode: requesterOptions?.accountActionEncryptionMode,
      accountSettings: requesterOptions?.accountSettings, agentIsolationEnabled: requesterOptions?.agentIsolationEnabled,
      mcpCatalog: requesterOptions?.mcpCatalog,
      homeFeatures: requesterOptions?.homeFeatures, withSessionAccountContext,
      readAdditionalHttpResponse: requesterOptions?.readAdditionalHttpResponse,
      additionalAccountCredentials: requesterOptions?.additionalAccountCredentials,
      installedCredentials: requesterOptions?.credentials,
      beforeEnvironmentProduction: requesterOptions?.beforeEnvironmentProduction,
      machineRpcMethods: requesterOptions?.machineRpcMethods, agentIsolation: requesterOptions?.agentIsolation,
      resolveCurrentMachineExecutionOriginContext: requesterOptions?.resolveCurrentMachineExecutionOriginContext });
  const { f, machine } = fixture;
  const signal: AbortSignal = fixture.signal;
  const runtimeController = controller ?? pluginReloadController;
  const cwd = unassociated ? join(f.directory, requesterOptions?.unassociatedDirectoryName ?? 'fresh-unassociated') : fixture.cwd;
  if (unassociated) await mkdir(cwd);
  await writeCredentialsTokenOnly(accountActionCredentials);
  await writeStoredCredentialsForServerId(serverId, accountActionCredentials);
  expect((await readStoredCredentialsForServerId(serverId))?.token === accountActionCredentials.token,
    'The Account Action fixture must retain its canonical Home credentials').toBe(true);
  if (requesterOptions?.ordinaryAccountSession) {
    daemonCredentials = await requesterOptions.installedSignIn?.(f.installation.installationId)
      ?? (await readStoredCredentialsForServerId(serverId))!;
  }
  const plugin = bundledAgentId ? await createAdmittedPluginRuntimeFixture({ happyHomeDir: f.directory,
    controller: runtimeController, runtimeOptions: { ...requesterOptions?.pluginRuntimeOptions, pluginIds: [`happier.agent.${bundledAgentId}`, ...(requesterOptions?.additionalPluginIds ?? [])] } })
    : await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: f.directory, controller: runtimeController,
    ...(requesterOptions?.additionalPluginIds || requesterOptions?.pluginRuntimeOptions ? { runtimeOptions: { ...requesterOptions.pluginRuntimeOptions,
      ...(requesterOptions.additionalPluginIds ? { pluginIds: ['acme.project-launch', ...requesterOptions.additionalPluginIds] } : {}) } } : {}),
    plugins: [authoredPlugin ?? { manifest: createPluginManifestV2Fixture({ id: 'acme.project-launch', contributes: { agents: [{ id: 'agent', title: 'Project launch Agent',
      runtime: { kind: 'custom' }, primary: 'sessions', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }] } }),
      files: { 'agent.mjs': `export function factory() { return { sessions: { open() { throw new Error('No Agent open at authorization'); } } }; }`,
        'daemon.mjs': `import { factory } from './agent.mjs';
        export function activate(api) { api.agents.register('agent', factory, {
          sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } }); }` } }] });
  onTestFinished(() => plugin.dispose());
  const pluginId = bundledAgentId ? `happier.agent.${bundledAgentId}` : 'acme.project-launch';
  const agent = [...plugin.registry.contributes.agentDefinitionsById.values()]
    .find(definition => definition.identity?.pluginId === pluginId);
  if (!agent?.identity) throw new Error(`Missing installed Agent declaration: ${pluginId}`);
  await plugin.registry.activateContributionsOnDemand([{ ...agent.identity, family: 'agents' }]);
  const retainedAgent = plugin.registry.agentRuntimesByAgentId.get(agent.id)?.sessionRunnerFactoryBinding;
  if (!retainedAgent) throw new Error(`Missing genuine retained Agent binding (${bundledAgentId ?? 'acme.project-launch/agent'}); registered: ${[...plugin.registry.agentRuntimesByAgentId.keys()].join(', ')}; diagnostics: ${JSON.stringify(plugin.registry.pluginDiagnosticsByPluginId[bundledAgentId ? `happier.agent.${bundledAgentId}` : 'acme.project-launch'])}`);
  const runner = requesterOptions?.runnerIdentity?.(f.directory)
    ?? { pid: process.pid, processStartTimeMs: 1, processCommandHash: 'a'.repeat(64),
      snapshotIdentity: `path:${resolve(fileURLToPath(new URL('../../../', import.meta.url)))}` };
  const sessionId = requesterOptions?.ordinaryAccountSession
    ? requesterOptions.ordinaryAccountSessionId ?? 'ordinary-native-owner' : 'project-session';
  const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid, sessionRunnerPid: process.pid, startedBy: 'daemon', happySessionId: sessionId,
    ...(requesterOptions?.reattachedFromDiskMarker ? { reattachedFromDiskMarker: true } : {}),
    ...(requesterOptions?.ordinaryAccountSession ? {} : { requesterWorkAttributionV1: f.bootstrap.attribution }),
    processStartTimeMs: runner.processStartTimeMs, processCommandHash: runner.processCommandHash,
    runnerAgentSourceCustodyV1: retainedAgent.sourceCustody,
    runnerAgentBootstrapIdentity: { agentId: retainedAgent.agentId, backendId: retainedAgent.agentId },
    runnerAgentInvocationContext: { cwd, environment: {}, providerBindingActive: false },
    spawnOptions: { directory: cwd, backendTarget: { kind: 'backend', backendId: retainedAgent.agentId } } };
  const trackedSessionsByKey = new Map([[tracked.trackingKey, tracked]]);
  const connectedServiceRuntimeRegistry = new ConnectedServiceRuntimeRegistry();
  let createRequesterRuntime: ((bootstrap: typeof f.bootstrap) => ReturnType<typeof createRequesterSessionRuntimeContext>) | null = null;
  let requesterRecoveryStage = 'not_requested';
  const resolveRequesterRuntime = createRequesterSessionRuntimeContextResolver({
    trackedSessions: trackedSessionsByKey,
    // Startup precedes construction of the real requester runtime factory.
    getCreateRuntime: () => createRequesterRuntime,
    recoverBootstrap: async ({ sessionId: id, attribution }) => {
      if (id !== sessionId) return null;
      requesterRecoveryStage = 'bootstrap';
      const bootstrap = await resolveRequesterSessionBootstrapFromCustody({ happyHomeDir: f.directory, serverId,
        serverHttpBaseUrl: serverUrl, sessionId: id, legacyOwnerCredentials: f.bootstrap.credentials,
        // The stored sign-in is the requester's. On another person's Machine the daemon holds its custodian's.
        ...((requesterOptions?.machineAccess?.custodianAccountId ?? 'requester') === 'requester' ? {}
          : { readInstalledAccountCredentials: async () => daemonCredentials }),
        ...(attribution ? { expectedAttribution: attribution } : {}), machineAdmissionBoundary: {
          machineId: 'machine', daemonToken: daemonCredentials.token, isHomeCurrent: f.isHomeCurrent, readInstallation: () => f.installation } });
      if (!bootstrap) requesterRecoveryStage = 'bootstrap_refused';
      return bootstrap;
    },
  });
  const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(f.directory, 'fixture-device-secret') });
  const spawnAwaiterByKey = new Map<SessionTrackingKey, (tracked: TrackedSession) => void>();
  const skillStore = createSkillStore({ happyHomeDir: f.directory });
  onTestFinished(async () => {
    await skillStore.releaseSkillSessionDirs(sessionId);
    await skillStore.collectSkillCache({ libraryDigests: [] });
  });
  const installedConnectedServiceApi = requesterOptions?.useInstalledConnectedServiceCredentialApi
    ? createConnectedServiceCredentialApi(daemonCredentials) : null;
  const daemonParams: Parameters<typeof startDaemonSessionControlRuntime>[0] = { machineId: 'machine', serverId, serverBaseUrl: serverUrl,
    resolveSessionSpawnDirectTargetTransport: requesterOptions?.resolveSessionSpawnDirectTargetTransport,
    externalSessionHostOperationOwner: requesterOptions?.externalSessionHostOperationOwner,
    agentIsolation: requesterOptions?.agentIsolation,
    admissionDrain: requesterOptions?.admissionDrain,
    isShuttingDown: requesterOptions?.isShuttingDown,
    isWaitingForAccountKey: requesterOptions?.isWaitingForAccountKey,
    isAccountKeyReceived: requesterOptions?.isAccountKeyReceived,
    managedProviderOperationAuthority: requesterOptions?.managedProviderOperationAuthority,
    skillStore,
    resolveCurrentMachineExecutionOriginContext: requesterOptions?.resolveCurrentMachineExecutionOriginContext,
    openTeamCredentialProviderBinding: requesterOptions?.openTeamCredentialProviderBinding,
    liveStreamCaptureRegistry: requesterOptions?.liveStreamCaptureRegistry,
    onComputerRoutesReady: requesterOptions?.onComputerRoutesReady,
    onMachineAccessLossReceiverReady: requesterOptions?.onMachineAccessLossReceiverReady,
    releaseSessionOwnedNativeBindings: requesterOptions?.releaseSessionOwnedNativeBindings,
    onLocalServicesRoutesReady: requesterOptions?.onLocalServicesRoutesReady,
    resolveServerFeaturesSnapshot: requesterOptions?.resolveServerFeaturesSnapshot,
    currentMachineHost: requesterOptions?.currentMachineHost,
    runtimeActionExecute: requesterOptions?.runtimeActionExecute,
    projectProviderModelsForAccount: requesterOptions?.projectProviderModelsForAccount,
    activatePurposeBindings: requesterOptions?.activatePurposeBindings,
    pluginChangeService: requesterOptions?.pluginChangeService,
    resolveQualifiedConnectedAccountV4Support: requesterOptions?.resolveQualifiedConnectedAccountV4Support,
    requesterSessionCustodyServerId: requesterOptions?.requesterSessionCustodyServerId,
    externalActionAccountId: requesterOptions?.externalActionAccountId ?? 'custodian', credentials: daemonCredentials,
    api: { getOrCreateSession: requesterOptions?.getOrCreateSession,
      ...(installedConnectedServiceApi
        ? { getAccountEncryptionMode: installedConnectedServiceApi.getAccountEncryptionMode.bind(installedConnectedServiceApi) } : {}),
    } as never,
    deviceLocalSecretStorage,
    pluginRuntimeController: plugin.controller, connectedServiceRuntimeRegistry,
    daemonSessionMutationCustody: { stageTranscriptMessage: async () => { throw new Error('No transcript mutation'); },
      stageTranscriptEvent: async () => ({ persisted: true, delivered: true }) },
    connectedServicesMaterializationBaseDir: join(f.directory, 'connected-services'),
    getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
    trackedSessionsByKey, spawnAwaiterByKey, spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
    getApiMachineForSessions: requesterOptions?.getApiMachineForSessions ?? (() => machine), spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
    resolveRequesterSessionRuntimeContext: resolveRequesterRuntime,
    releaseRequesterSessionRuntimeContext: async context => {
      await releaseUnretainedRequesterSessionRuntimeContext(context,
        [...trackedSessionsByKey.values()].map(session => session.requesterSessionRuntimeContext));
    },
    connectedServicesRestartRequestedSessions: new Set(), beforeShutdown: async () => {},
    onHappySessionWebhook: createOnHappySessionWebhook({ trackedSessionsByKey, spawnAwaiterByKey, deviceLocalSecretStorage }),
    requestShutdown() {}, processEnv: { NODE_ENV: 'test', ...requesterOptions?.processEnv } };
  let daemon = await startDaemonSessionControlRuntime(daemonParams);
  onTestFinished(async () => {
    // The test process owns both ends of the loopback transport.
    await closeDaemonControlHttpDispatcher();
    await daemon.stopControlServer();
  });
  // Full daemon startup binds its produced Account ingress to the Machine.
  // The launch-only fixture predates that owner and cannot publish its routes.
  const machineRpcLifecycle = machine.setRPCHandlers({ spawnSession: daemon.spawnSession, stopSession: daemon.stopSession, requestShutdown() {} }, {
    ...(daemon.externalActionIngressOwner ? { externalActionIngressOwner: daemon.externalActionIngressOwner } : {}),
    // Rebinding produced daemon routes must retain the same admitted Account
    // policy; invocation-owned settings are not ambient focused-Account state.
    ...(fixture.actionsSettingsProvider ? { actionsSettingsProvider: fixture.actionsSettingsProvider } : {}),
  });
  createRequesterRuntime = async bootstrap => {
    requesterRecoveryStage = 'runtime';
    const context = await createRequesterSessionRuntimeContext({ bootstrap,
      providerAccountUsageStore: daemon.resolveProviderAccountUsageStore(bootstrap.attribution),
      activeServerDir: f.directory, connectedServicesMaterializationBaseDir: join(f.directory, 'requester-connected-services'),
      resolveQualifiedConnectedAccountV4Support: requesterOptions?.resolveQualifiedConnectedAccountV4Support ?? (() => 'indeterminate'),
      coordinatorInput: { machineId: 'machine', machineIdProvider: () => 'machine', runtimeId: 'project-runtime', happyHomeDir: f.directory,
        logger: { debug() {}, info() {}, warn() {} }, processEnv: { NODE_ENV: 'test',
          HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' },
        trackedSessionsByKey, connectedServiceRuntimeRegistry,
        connectedServiceAuthGroupPreTurnSwitchCoordinator: daemon.connectedServiceAuthGroupPreTurnSwitchCoordinator } });
    if (context) onTestFinished(() => context.dispose());
    requesterRecoveryStage = context ? 'ready' : 'runtime_refused';
    return context;
  };
  if (requesterOptions?.retainIncompleteRequesterCustody) {
    const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: f.directory,
      sessionId, attribution: f.bootstrap.attribution, credentials: f.bootstrap.credentials });
    onTestFinished(custody.cleanup);
  }
  // Ordinary or deliberately incomplete targets cannot recover a private birth.
  // Keep the separately admitted Account runtime for fixture callers, but do
  // not attach it to the tracked Session: real dispatch must still recover and
  // reject incomplete custody through the production resolver.
  const freshRequester = requesterOptions?.freshRequesterCustody;
  const requester = freshRequester || requesterOptions?.ordinaryAccountSession || requesterOptions?.retainIncompleteRequesterCustody
    ? await createRequesterRuntime(f.bootstrap) : await resolveRequesterRuntime(sessionId, f.bootstrap.attribution);
  if (!requester) throw new Error(`Missing requester runtime (${requesterRecoveryStage})`);
  if (freshRequester) tracked.requesterSessionRuntimeContext = requester;
  const services = readControl()?.agentRuntimeDaemonServices;
  if (!services) throw new Error('Missing production private dispatcher');
  let sequence = 0;
  const dispatch = async (operation: AgentRuntimeDaemonServiceRequestV1['operation'], executionRunSnapshotId?: string, callerSignal?: AbortSignal) => AgentRuntimeDaemonServiceResponseV1Schema.parse(await services.dispatch(
    AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1, context: { token: 'a'.repeat(43), sessionId,
      ...(executionRunSnapshotId ? { executionRunSnapshotId } : {}) }, operation }),
    { sessionId, runner, retainedAgent, trackedSession: tracked, invocationContext: tracked.runnerAgentInvocationContext!,
      isCurrent: async () => true, signal: callerSignal ? AbortSignal.any([signal, callerSignal]) : signal }));
  const operationBase = (invocationId = 'cold-invocation') => ({ invocationId, requestId: `request-${++sequence}` });
  return { ...fixture, signal, cwd, dispatch, operationBase, sessionId, retainedAgent, requester, runner, tracked, plugin, trackedSessionsByKey, connectedServiceRuntimeRegistry, spawnAwaiterByKey, daemon,
    async restartDaemonControl(whileStopped) {
      await daemon.stopControlServer();
      whileStopped?.();
      const replacementMachine = fixture.createMachine();
      daemon = await startDaemonSessionControlRuntime({
        ...daemonParams,
        getApiMachineForSessions: () => replacementMachine,
        trackedSessionsByKey: new Map(trackedSessionsByKey),
        connectedServiceRuntimeRegistry: new ConnectedServiceRuntimeRegistry(),
      });
      return daemon;
    },
    sessionsRoleFamily: machineRpcLifecycle.sessionsRoleFamily,
    resolveRequesterRuntime,
    readRequesterRecoveryStage: () => requesterRecoveryStage,
    async replaceRequesterRuntime() {
      await tracked.requesterSessionRuntimeContext?.dispose();
      const replacement = await resolveRequesterRuntime(sessionId, tracked.requesterWorkAttributionV1);
      if (!replacement) throw new Error('Missing replacement requester runtime');
      return replacement;
    },
  };
}
