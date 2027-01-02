import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, expect, it, vi, onTestFinished } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { FeaturesResponseSchema, SessionExecutionRunBrokerAuthorityResponseV1Schema } from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { bindRestrictedSessionSocketSigningPathV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ConnectedAccountSessionModelRefV2Schema } from '@happier-dev/protocol/providers/selection/v2';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionAutoFollowPreferencesResponseSchema, SESSION_FOLLOW_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/api';
import { DEFAULT_SESSION_AUTO_FOLLOW_PREFERENCES_V1, DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { configuration, reloadConfiguration } from '@/configuration';
import { readStoredCredentials, writeCredentialsTokenOnly, writeDaemonState, writeStoredCredentialsForServerId } from '@/persistence';
import { retireRequesterSessionCredentialCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import * as daemonControlHttp from '@/daemon/controlHttp';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority,
  HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { captureProcessBirthWitness, readProcessIdentityByPid } from '@/daemon/processIdentity';
import { resolveSessionRunnerEntrypointIdentityFromProcessCommand } from '@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity';
import { hashProcessCommand, writeSessionMarker } from '@/daemon/sessionRegistry';
import { listExecutionRunMarkers } from '@/daemon/executionRunRegistry';
import { resolveDaemonExecutionRunBrokerAuthority } from '@/daemon/executionRunBrokerAuthority';
import { createRunnerAgentSessionRuntimeSource } from '@/agent/runtime/session/process/runnerAgentSessionRuntimeSource';
import { AgentRuntimeDaemonServiceRequestV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { createNativeAgentRuntimeSessionPlanFixture, createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { projectEngineRuntimeContributionFromAgent } from '@/agent/runtime/registry/engineRegistry/contributions';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { resolveHostSessionRuntimeFactoryResult } from '@/agent/runtime/session/loop/factoryResult';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createSessionRpcAuthorization } from '@/api/session/client/sessionRpcAuthorization';
import { createBaseSessionForAttach } from '@/agent/runtime/createBaseSessionForAttach';
import { buildRestrictedSessionRuntime, readRestrictedSessionLaunchPrincipal, RestrictedSessionSocketProofSchema } from '@/agent/runtime/sessionAttachPayload';
import { createSessionAttachFile } from '@/daemon/sessionAttachFile';
import { readScopedSessionHomeAuthority } from '@/daemon/spawn/scopedSessionHomeCalls';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createSnapshotSessionPendingTransport } from '@/rpc/handlers/executionRuns/sessionRunnerSnapshot.fixture';
import { registerSessionClientRuntimeHandlers } from '@/api/session/client/executionRuns/registerSessionClientRuntimeHandlers';
import { applySessionRuntimeControls } from '@/api/session/sessionRuntimeControls';
import { applyRunnerMcpSessionContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createRoleSourceReader } from '@/session/roles/roleSources';
import { createSessionRoleContext } from '@/session/roles/sessionRoleContext';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import type { SessionRuntimeControls } from '@/rpc/handlers/sessionControls';
import type { ExecutionRunHostBridgeContract } from '@/agent/runtime/bridges/executionRun/executionRunBridgeContract';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import type { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';
import * as socketTransport from '@/session/transport/rpc/withUserScopedRpcSocket';
import { registerLocalSessionRpcTarget } from '@/session/transport/rpc/localSessionRpcChannel';
import { openTeamCredentialProviderBroker } from '@/api/client/providerBrokerApi';
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1, ProviderBrokerOpenRequestV1Schema, type ProviderBrokerOpenRequestV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { logger } from '@/ui/logger';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { resolveConnectedServiceMaterializedRootDir } from '@/daemon/connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';

const boundary = vi.hoisted(() => ({ control: null as unknown }));
// Capture the fixture's installed control services and start the real loopback router.
vi.mock('@/daemon/controlServer', async original => {
  const actual = await original<typeof import('@/daemon/controlServer')>();
  return { ...actual, startDaemonControlServer: (input: Parameters<typeof actual.startDaemonControlServer>[0]) => {
    boundary.control = input;
    return actual.startDaemonControlServer(input);
  } };
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); reloadConfiguration(); });

it.each(['Full', 'Restricted'] as const)('runs a foreign recipient’s applied Team model with %s access using live requester authority', async access => {
  const restricted = access === 'Restricted';
  const signedStartToken = 'fixture-scoped-session-start';
  const homeIdentityId = 'srv_runabroad_fixture';
  vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
  vi.stubEnv('HAPPIER_FEATURE_PROVIDERS__ENABLED', '1');
  vi.stubEnv('HAPPIER_BUILD_FEATURES_ALLOW', 'execution.runs,providers');
  vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', '');
  const agentId = 'acme.project-launch/agent';
  const target = { kind: 'builtInAgent' as const, agentId };
  const teamSelection = { kind: 'team_credential_provider_model' as const, teamId: 'shared-team', resourceId: 'shared-resource',
    expectedResourceRevision: 3, deliveryMode: 'brokered' as const, agentTargetKey: `agent:${agentId}`, modelId: 'shared-model' };
  const features = { status: 'ready' as const, features: FeaturesResponseSchema.parse({
    features: { execution: { enabled: true, runs: { enabled: true } }, providers: { enabled: true } }, capabilities: { serverIdentity: { serverIdentityId: homeIdentityId } },
  }) };
  const runAuthority: unknown[] = [];
  const opens: unknown[] = [];
  const foreignAuthority: unknown[] = [];
  const installedAccountToken = `e30.${Buffer.from(JSON.stringify({ sub: 'custodian',
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
  let brokerResourceAvailable = true;
  const daemonFailures: unknown[] = [];
  const authorityDiagnostics = vi.spyOn(logger, 'infoFile');
  let fixture: Awaited<ReturnType<typeof createInstalledProjectAgentDaemonFixture>>;
  const openTeamCredentialProviderBinding: NonNullable<Parameters<typeof startDaemonSessionControlRuntime>[0]['openTeamCredentialProviderBinding']> = async input => {
    if (input.consumer?.kind === 'execution_run') {
      // The provider adapter can be simulated. The broker open must use the real Home client.
      const request: ProviderBrokerOpenRequestV1 = { v: 1, resourceId: input.resourceId,
        expectedResourceRevision: input.expectedResourceRevision, modelId: input.modelId, sourceRevision: 'example-source',
        initiatorMachineId: 'machine', consumer: input.consumer, application: { agentTargetKey: input.agentTargetKey,
          implementationIdentity: { pluginId: 'acme.project-launch', localId: 'gateway' },
          endpointTemplateId: 'responses', protocol: 'openai-responses' },
      };
      if (restricted) {
        expect(input.providerSettingsOperationContext).toBeUndefined();
        expect(input.brokerAuthority?.accountId).toBe('requester');
      }
      const broker = input.brokerAuthority ? await input.brokerAuthority.open(request, input.signal)
        : await openTeamCredentialProviderBroker({ request, signal: input.signal,
            token: input.providerSettingsOperationContext?.credentials.token ?? installedAccountToken,
            serverBaseUrl: 'https://session-home.test' });
      if (!broker.ok) throw new SessionTeamCredentialLaunchUnavailableError(broker.reasonCode, 'binding');
    }
    opens.push(input);
    return { providerBinding: {
      source: { kind: 'team_resource' as const, resourceId: 'shared-resource', resourceRevision: 3 },
      model: { id: input.modelId, name: input.modelId },
      upstream: { protocol: 'openai-responses' as const, normalizedUrl: 'http://127.0.0.1:43123/v1', credential: 'apiKey' as const },
      materialization: { v: 1 as const, kind: 'spawnEnv' as const },
    }, environmentOverlay: [{ name: 'FOREIGN_TEAM_MODEL', value: input.modelId, source: 'provider' as const }],
      additionalRedactionValues: [], cleanup: async () => {} };
  };
  fixture = await createInstalledProjectAgentDaemonFixture(() => boundary.control as Parameters<typeof startDaemonControlServer>[0],
    undefined, true, { manifest: createPluginManifestV2Fixture({ id: 'acme.project-launch',
      ...(restricted ? { hostAccess: { required: [{ id: 'native-home', capability: 'environment',
        reason: 'Read the declared native home.', scope: { keys: ['FOREIGN_AGENT_NATIVE_HOME'] } }], optional: [] } } : {}),
      contributes: {
      connectedAccountDescriptors: [{ id: 'subscription', title: 'Native Account', authentication: {
        defaultModeId: 'token', modes: [{ id: 'token', kind: 'manual', outcomeReconciliation: 'none',
          fields: [{ id: 'token', title: 'Token', secret: true, schema: { type: 'string' } }] }],
      } }],
      agents: [{
      id: 'agent', title: 'Foreign Team native Agent', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
      connectedAccounts: [{ purpose: 'native-subscription', service: 'subscription', materializationKinds: ['httpHeaders'] }],
      providerRequirements: { acceptsProtocols: ['openai-responses'], required: { streaming: true },
        credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
        authIsolation: { suppressConnectedServiceIds: ['acme.project-launch/subscription'], ownedEnvKeys: ['FOREIGN_TEAM_MODEL'] },
        materialization: 'spawnEnv', applyPolicy: 'restart_session', supportsFreeformModelIds: true },
    }] } }), files: {
      'agent.mjs': `import { appendFile } from 'node:fs/promises'; import { join } from 'node:path';
        export function factory() { return { sessions: { async open(request) {
          let emit; let sequence = 0;
          await appendFile(join(request.cwd, 'foreign-native-opens.jsonl'), JSON.stringify({ model: request.launchEnvironment?.values?.FOREIGN_TEAM_MODEL, nativeHome: request.launchEnvironment?.values?.FOREIGN_AGENT_NATIVE_HOME }) + '\\n');
          return { async send(input) {
            await appendFile(join(request.cwd, 'foreign-native-tasks.jsonl'), JSON.stringify(input.input.text) + '\\n');
            const event = body => emit({ sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: Date.now(), ...body });
            event({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            event({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
            event({ kind: 'message-delta', turnId: input.delivery.turnId, channel: 'assistant',
              text: JSON.stringify({ summary: 'FOREIGN_TEAM_NATIVE_CHILD_ANSWER', deliverables: [{ id: 'answer', title: 'Inherited Team child answer' }] }) });
            event({ kind: 'turn-complete', turnId: input.delivery.turnId });
            return { status: 'admitted' };
          }, async cancel(request) { return { status: 'requested', turnId: request.turnId }; },
            watch(listener) { emit = listener; return { dispose() {} }; }, async dispose() {} };
        } } }; }`,
      'daemon.mjs': `import { factory } from './agent.mjs'; export function activate(api) {
        const unused = async () => { throw new Error('No native credential may be opened'); };
        api.connectedAccounts.register('subscription', {
          authentication: { modes: { token: { kind: 'manual', complete: unused } } },
          refresh: unused, revoke: unused, status: unused, materialize: unused,
        });
        api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 },
          ${restricted ? `connectedAccountLaunch: { stateSharingDescriptor: {
            nativeHome: { environmentKey: 'FOREIGN_AGENT_NATIVE_HOME', defaultRelativePath: '.foreign-agent', materializedDirectoryName: 'native-home' },
            providerSupportStatus: 'supported', config: { supported: true, modes: ['isolated'], entries: [] },
            state: { supported: true, modes: ['isolated'], entries: [] },
            authIsolation: { mode: 'materialized_home', secretEntries: ['credential.json'] },
          } },` : ''}
          providerBinding: { v: 1, adapterVersion: 1, prepare() { return { v: 1, materialization: 'spawnEnv' }; },
            materialize(input) { return { v: 1, kind: 'spawnEnv', env: [{ name: 'FOREIGN_TEAM_MODEL', value: input.binding.selection.model.id, source: 'provider' }] }; } } }); }`,
    } }, undefined, { credentials: { token: installedAccountToken, encryption: null }, openTeamCredentialProviderBinding, machineAccess: { custodianAccountId: 'custodian', role: 'use' },
      resolveServerFeaturesSnapshot: () => features, homeServerIdentityId: homeIdentityId });
  const { f, daemon, sessionId, requester, tracked, retainedAgent, cwd } = fixture;
  expect(requester.bootstrap.credentials.token === installedAccountToken).toBe(false);
  expect(Boolean(await readStoredCredentials())).toBe(true);
  if (restricted) {
    // The setup fixture hung an Account bootstrap off this Session. The
    // Restricted runner and daemon have only the installed sign-in and scoped start.
    await requester.dispose();
    const installedCredentials = { token: installedAccountToken, encryption: null };
    await writeCredentialsTokenOnly(installedCredentials);
    await writeStoredCredentialsForServerId('session-home', installedCredentials);
    expect((await readStoredCredentials())?.token).toBe(installedAccountToken);
    expect(await retireRequesterSessionCredentialCustody({ happyHomeDir: f.directory, sessionId,
      serverId: f.bootstrap.attribution.serverId })).toBe(true);
    tracked.requesterSessionRuntimeContext = undefined;
    tracked.scopedSessionRequester = { attribution: { ...f.bootstrap.attribution, serverId: homeIdentityId },
      homeServerIdentityId: homeIdentityId,
      start: { v: 1, token: signedStartToken,
        binding: { actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 },
          accountEncryptionMode: 'plain', accountId: 'requester', custodianAccountId: 'custodian',
          serverIdentityId: homeIdentityId, machineId: 'machine', installationId: f.installation.installationId,
          requestId: 'guest-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
          restrictedTarget: true },
      },
    };
    // Spawn registration retains the signed attribution alongside the scoped start.
    tracked.requesterWorkAttributionV1 = tracked.scopedSessionRequester.attribution;
  }
  const homePost = vi.mocked(axios.post).getMockImplementation();
  if (!homePost) throw new Error('Missing installed Home HTTP boundary');
  vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
    if (new URL(String(url)).pathname !== PROVIDER_BROKER_OPEN_HTTP_PATH_V1) return await homePost(url, body, options);
    expect(options?.headers?.Authorization).toBe(`Bearer ${restricted ? installedAccountToken : requester.bootstrap.credentials.token}`);
    expect(options?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(restricted ? signedStartToken : undefined);
    const request = ProviderBrokerOpenRequestV1Schema.parse(body);
    expect(request).toMatchObject({ resourceId: teamSelection.resourceId, modelId: teamSelection.modelId,
      initiatorMachineId: 'machine', consumer: { kind: 'execution_run' } });
    if (request.consumer.kind !== 'execution_run') throw new Error('Expected attached Run broker open');
    if (restricted) expect(request.consumer).toMatchObject({ sessionId });
    const authority = await resolveDaemonExecutionRunBrokerAuthority({ v: 1, requestNonce: '11111111-1111-4111-8111-111111111111',
      serverIdentityId: homeIdentityId, requestingAccountId: 'requester', workerMachineId: 'machine',
      executionRunId: request.consumer.executionRunId, expectedOccurrenceId: null }, {
      currentIdentity: { serverIdentityId: homeIdentityId, machineId: 'machine' },
      listMarkers: listExecutionRunMarkers,
      resolveLiveAuthority: async request => request.sessionId === null
        ? { status: 'not_current', reason: 'detached' }
        : await daemon.resolveExecutionRunLiveBrokerAuthority({ ...request, sessionId: request.sessionId }),
    });
    runAuthority.push(authority);
    foreignAuthority.push(await daemon.resolveExecutionRunLiveBrokerAuthority({
      sessionId, requestingAccountId: 'another-account',
      executionRunId: request.consumer.executionRunId, expectedOccurrenceId: null,
    }));
    if (authority.status !== 'current') return { status: 200, data: { ok: false, reasonCode: 'execution_run_authority_unavailable' } };
    expect(authority).toMatchObject({ requestingAccountId: 'requester', parentSessionId: sessionId,
      teamCredentialProviderModel: { resourceId: teamSelection.resourceId, deliveryMode: 'brokered' } });
    if (!brokerResourceAvailable) return { status: 200, data: { ok: false, reasonCode: 'resource_unavailable' } };
    const endpointId = 'b'.repeat(64);
    return { status: 200, data: { ok: true, authority: { payload: {
      v: 1, grantId: 'grant', aud: 'happier-provider-broker-route-v1', issuedAt: 1, expiresAt: 2, teamId: teamSelection.teamId,
      resourceId: request.resourceId, sourceRevision: request.sourceRevision, brokerPlacementFingerprint: 'c'.repeat(64), initiatorTokenEpoch: 0,
      initiator: { accountId: 'requester', machineId: 'machine', endpointId: 'a'.repeat(64) },
      target: { custodianAccountId: 'model-lender', machineId: 'broker', endpointId },
      consumer: { kind: 'execution_run', executionRunId: request.consumer.executionRunId },
      executionRunOccurrenceId: authority.occurrenceId, application: request.application,
    }, signature: { alg: 'ml-dsa-65', keyId: 'home', valueBase64Url: 'A'.repeat(4412) } },
      target: { custodianAccountId: 'model-lender', brokerMachineId: 'broker', endpointId, endpointRevision: 1, endpoint: { endpointId } } } };
  });
  let ambientPurposeUnavailable = false;
  const ambientPurposeReads: string[] = [];
  const homeGet = vi.mocked(axios.get).getMockImplementation();
  if (!homeGet) throw new Error('Missing installed Home HTTP boundary');
  const providerModelSelection = { agentTargetKey: teamSelection.agentTargetKey, modelId: teamSelection.modelId };
  const acceptedTeamCredentialBinding = { v: 1 as const, slot: { kind: 'provider_model' as const },
    resourceId: teamSelection.resourceId, expectedResourceRevision: teamSelection.expectedResourceRevision,
    deliveryMode: teamSelection.deliveryMode, teamId: teamSelection.teamId, providerModelSelection };
  vi.mocked(axios.get).mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (ambientPurposeUnavailable && path === '/v1/account/entity-rows/connected-accounts/purposes') {
      ambientPurposeReads.push(path);
      return { status: 503, data: { error: 'unavailable' } };
    }
    if (path === SESSION_FOLLOW_HTTP_PATHS_V1.preferences) return { status: 200,
      data: SessionAutoFollowPreferencesResponseSchema.parse({
        ...DEFAULT_SESSION_AUTO_FOLLOW_PREFERENCES_V1, ...DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1,
      }) };
    if (path === '/v1/account/entity-rows/prompt-library') return { status: 200,
      data: PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed',
        rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
          content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) }) };
    if (path === '/v1/account/entity-rows/mcp') return { status: 200, data: { status: 'absent' } };
    if (path === '/v1/machines/machine' || path === '/v1/machines') {
      const { data } = await homeGet('https://session-home.test/v1/machines/machine', options);
      const machine = { ...data.machine, kind: 'persistent', active: true, activeAt: Date.now(), revokedAt: null, replacedByMachineId: null };
      return { status: 200, data: path === '/v1/machines' ? [machine] : { machine } };
    }
    const response = await homeGet(url, options);
    if (path !== `/v2/sessions/${sessionId}` || response.status !== 200) return response;
    const { session } = V2SessionByIdResponseSchema.parse(response.data);
    const scoped = options?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === signedStartToken;
    return { ...response, data: { ...response.data,
      session: { ...session, acceptedTeamCredentialBinding, ...(scoped ? { dataEncryptionKey: null } : {}) },
      ...(scoped ? { accessKey: { machineEnvelope: null }, restrictedRuntimeAdmission: { v: 1 } } : {}),
    } };
  });
  const originalTitle = process.title;
  process.title = join(f.directory, 'src', 'index.ts');
  onTestFinished(() => { process.title = originalTitle; });
  const identity = await readProcessIdentityByPid(process.pid);
  if (!identity?.processStartTimeMs) throw new Error('Missing runner OS identity');
  const entrypoint = resolveSessionRunnerEntrypointIdentityFromProcessCommand(identity.command);
  if (entrypoint.status !== 'known') throw new Error('Missing runner entrypoint');
  Object.assign(fixture.runner, { processStartTimeMs: identity.processStartTimeMs,
    processCommandHash: hashProcessCommand(identity.command), snapshotIdentity: entrypoint.comparableId });
  Object.assign(tracked, { processStartTimeMs: fixture.runner.processStartTimeMs, processCommandHash: fixture.runner.processCommandHash,
    spawnOptions: { directory: cwd, backendTarget: target,
      modelSelection: { v: 1, updatedAt: 1, ref: { ...providerModelSelection, providerConnectionId: null } },
      teamCredentialBindings: [acceptedTeamCredentialBinding] } });
  const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir: f.directory, publicReleaseRing: configuration.publicReleaseRing });
  tracked.agentRuntimeDaemonServiceAuthorityFilePath = authorityPath;
  await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
    processStartTimeMs: fixture.runner.processStartTimeMs, processCommandHash: fixture.runner.processCommandHash,
    requesterWorkAttributionV1: tracked.requesterWorkAttributionV1,
    ...(tracked.scopedSessionRequester ? { scopedSessionRequester: tracked.scopedSessionRequester } : {}),
    runnerAgentSourceCustodyV1: retainedAgent.sourceCustody, agentRuntimeDaemonServiceAuthorityFilePath: authorityPath });
  const issued = await publishAgentRuntimeDaemonServiceAuthority({ happyHomeDir: f.directory, publicReleaseRing: configuration.publicReleaseRing,
    path: authorityPath, sessionId, runner: fixture.runner, retainedAgent, httpPort: daemon.controlPort });
  tracked.agentRuntimeDaemonServiceCapabilityHash = issued.capabilityDigest;
  writeDaemonState({ pid: process.pid, httpPort: daemon.controlPort, controlToken: daemon.controlToken,
    startedAt: Date.now(), startedWithCliVersion: '0.0.0' });
  vi.stubEnv(HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY, authorityPath);
  const readControlHttp = daemonControlHttp.readDaemonControlHttpResponse;
  const controlLifetime = new AbortController();
  onTestFinished(() => controlLifetime.abort());
  vi.spyOn(daemonControlHttp, 'readDaemonControlHttpResponse').mockImplementation(async input => {
    const response = await readControlHttp(input.httpPort === daemon.controlPort ? {
      ...input, signal: input.signal ? AbortSignal.any([input.signal, controlLifetime.signal]) : controlLifetime.signal,
    } : input);
    if (input.httpPort === daemon.controlPort && input.path === '/agent-runtime/session/services/v1') {
      const request = AgentRuntimeDaemonServiceRequestV1Schema.parse(input.body);
      const body = JSON.parse(response.body);
      if (!body.ok) daemonFailures.push({ operation: request.operation.kind, response: body });
    }
    return response;
  });
  const source = await createRunnerAgentSessionRuntimeSource({ happyHomeDir: f.directory, publicReleaseRing: configuration.publicReleaseRing,
    authorityFilePath: authorityPath, expectedSessionId: sessionId });
  if (!source) throw new Error('Missing retained native source');
  onTestFinished(() => source.retire?.());
  const metadata = createTestMetadata({ path: cwd, machineId: 'machine', runtimeDescriptorV1: { v: 1, agentId, agent: {} },
    mcpSelectionV1: { v: 1, managedServersEnabled: false, happierToolsEnabled: true,
      forceIncludeServerIds: [], forceExcludeServerIds: [] } });
  const sessionServer = { serverId: 'session-home', serverUrl: 'https://session-home.test' };
  const rpcHandlerManager = restricted ? new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session',
    localMachineId: 'machine', encryptionMode: 'plain', logger: () => {},
    authorizeRequest: createSessionRpcAuthorization({ sessionId, localMachineId: 'machine', serverUrl: sessionServer.serverUrl,
      isClosed: () => false, readHomeServerIdentityId: () => homeIdentityId }),
  }) : undefined;
  let principal: ReturnType<typeof readRestrictedSessionLaunchPrincipal> = { token: f.bootstrap.credentials.token };
  if (restricted) {
    const scoped = tracked.scopedSessionRequester;
    if (!scoped) throw new Error('Missing scoped Session custody');
    const signed = await readScopedSessionHomeAuthority({ token: installedAccountToken,
      serverId: sessionServer.serverId, serverHttpBaseUrl: sessionServer.serverUrl }, scoped);
    if (!signed) throw new Error('No signed authority for the scoped Session');
    const proof = RestrictedSessionSocketProofSchema.parse(await signed.authority.authorizeRequest({ method: 'GET',
      path: bindRestrictedSessionSocketSigningPathV1(sessionId) }));
    const detailProof = RestrictedSessionSocketProofSchema.parse(await signed.authority.authorizeRequest({ method: 'GET',
      path: `/v2/sessions/${encodeURIComponent(sessionId)}` }));
    const restrictedSessionRuntime = buildRestrictedSessionRuntime({ sessionId, binding: signed.authorization.binding,
      projection: signed.authority.projection, machineBearer: installedAccountToken, proof, detailProof });
    const { filePath } = await createSessionAttachFile({ happySessionId: sessionId, payload: { v: 2, encryptionMode: 'plain',
      restrictedSessionRuntime, snapshot: { metadataLayoutVersion: 1,
        metadata: { v: 1, machineId: 'machine', path: cwd },
        metadataVersion: 1, agentState: null, agentStateVersion: 1 } } });
    const base = await createBaseSessionForAttach({ existingSessionId: sessionId, metadata,
      sessionAttachFilePath: filePath, state: { controlledByUser: false } });
    principal = readRestrictedSessionLaunchPrincipal(base, installedAccountToken);
    expect(principal).toEqual({ token: installedAccountToken, runtimePrincipalAccountId: 'requester' });
  }
  let manager: ExecutionRunHostBridgeContract | undefined;
  const session = createMutableApiSessionClientFixture({ sessionId, metadata,
    serverBinding: { serverId: 'session-home', serverUrl: 'https://session-home.test' }, overrides: {
    ...createSnapshotSessionPendingTransport('requester'),
    ...(rpcHandlerManager ? { rpcHandlerManager } : {}),
    ownAccountId: 'requester',
    getServerFeaturesSnapshot: () => features,
    enqueueSessionEventCommitted: async () => ({ persisted: true, delivered: true }),
    enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true }),
    setExecutionRunWorkerUpdateSource: value => { manager = value; },
  } });
  const agent = fixture.plugin.registry.contributes.agentDefinitionsById.get(agentId);
  if (!agent) throw new Error('Missing admitted Agent declaration');
  const permissions = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Foreign Team]' });
  const plan = await createNativeAgentRuntimeSessionPlanFixture({ createRuntime: source.createRuntime, identity: source.identity,
    backend: projectEngineRuntimeContributionFromAgent(agent, agentId), agent,
    createSessionHostServiceOwners,
    prepareTeamCredentialProviderBinding: source.prepareTeamCredentialProviderBinding,
    createInvocationServices: input => source.createInvocationServices({ pluginId: source.identity.pluginId,
      pluginVersion: source.identity.pluginVersion, agentId, occurrenceId: source.identity.occurrenceId,
      ...input, isOccurrenceCurrent: source.identity.isCurrent }),
    authorizeNewTurn: source.authorizeNewTurn, attestSessionOpen: source.attestSessionOpen, retireRuntimeSource: source.retire,
    sessionInput: buildPluginSessionBindingInput({ ...tracked.spawnOptions, credentials: f.bootstrap.credentials, directory: cwd, backendTarget: target }),
  });
  const parent = await plan.config.createSessionRuntime({ directory: cwd, metadata, machineId: 'machine', session, transcriptSession: session,
    messageBuffer: {}, messageQueue: new MessageQueue2<{ permissionMode: string }, { text: string }>(mode => mode.permissionMode),
    mcpServers: {}, permissionHandler: permissions,
    getPermissionMode: () => 'default', memoryRecallGuidanceEnabled: false } as never).catch(error => {
      throw new Error(JSON.stringify({ daemonFailures,
        authority: authorityDiagnostics.mock.calls.filter(([message]) => String(message).includes('Daemon service authority refused')),
        cause: error instanceof Error ? error.message : String(error) }));
    });
  onTestFinished(async () => { await (parent.operations as unknown as { resetOrDisposeRuntime(): Promise<void> }).resetOrDisposeRuntime(); });
  const { nativeRuntime } = resolveHostSessionRuntimeFactoryResult(parent);
  const nativeParent = nativeRuntime as { prepareRunTeamCredentialProviderBinding: NonNullable<SessionRuntimeControls['prepareRunTeamCredentialProviderBinding']>;
    readAppliedTeamCredentialModel(): typeof teamSelection | null };
  expect(nativeParent.readAppliedTeamCredentialModel()).toEqual(teamSelection);
  const connectedAccountSelection = ConnectedAccountSessionModelRefV2Schema.parse({
    source: 'connected_account', agentTargetKey: teamSelection.agentTargetKey, modelId: teamSelection.modelId,
    purpose: { consumer: { pluginId: 'acme.project-launch', localId: 'provider' }, purpose: 'model-inference' },
    endpointTemplateId: 'responses',
  });
  let parentUsesConnectedAccount = false;
  const readAppliedChildSelection: NonNullable<SessionRuntimeControls['readAppliedChildSelection']> = async () => {
    if (parentUsesConnectedAccount) return {
      status: 'applied', backendTarget: target, modelId: connectedAccountSelection.modelId,
      modelSelection: connectedAccountSelection, connectedServices: null,
    };
    const applied = nativeParent.readAppliedTeamCredentialModel();
    return applied ? { status: 'applied', backendTarget: target, modelId: applied.modelId,
      teamCredentialModel: applied, permissionMode: 'read-only', connectedServices: { v: 2, bindingsByServiceId: {
        // The parent's Team model was admitted through a brokered Provider purpose.
        // Its original service selection is also present in the applied readback.
        'happier.agent.muse/muse-account': { source: 'team_resource', resourceId: applied.resourceId, deliveryMode: 'brokered' },
      } } } : { status: 'unavailable' };
  };
  const controls: Partial<SessionRuntimeControls> = {};
  applySessionRuntimeControls(controls, {
    prepareRunTeamCredentialProviderBinding: nativeParent.prepareRunTeamCredentialProviderBinding.bind(nativeParent),
    readPermissionHandler: () => permissions,
    resolveAccountSettingsSnapshot: async () => restricted ? null : requester.readAccountSettingsSnapshot(),
    readAppliedChildSelection,
  });
  const registration = registerSessionClientRuntimeHandlers({ ...sessionServer, ...principal, localMachineId: 'machine',
    rpcHandlerManager: session.rpcHandlerManager,
    readOwnerAccountCredentials: async () => restricted ? null : f.bootstrap.credentials,
    metadataPath: cwd, metadata, sessionId, session, getSessionMetadata: () => session.getMetadataSnapshot(), sessionRuntimeControls: controls,
    getServerFeaturesSnapshot: () => features,
    enqueueSessionUserMessage: () => {}, enqueueUserTextMessageCommitted: async () => ({ persisted: true, delivered: true }),
    enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true }),
    enqueueVoiceAgentTranscriptTurnCommitted: async () => ({ persisted: true, delivered: true }),
    sendAgentMessageEphemeral: () => ({ accepted: true, epoch: 0 }), getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
    persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
  });
  onTestFinished(async () => { await manager?.dispose?.(); await registration.dispose(); });
  const daemonBirth = await captureProcessBirthWitness(process.pid);
  if (!daemonBirth) throw new Error('Could not prove the test daemon process birth');
  // A Full-access runner on a foreign computer serves admitted starts locally.
  // Its Session-scoped socket cannot receive the owner's generic Session RPC.
  const runnerCredentialToken = `e30.${Buffer.from(JSON.stringify({ sub: 'requester',
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
  const handleLocalRequest = vi.fn(async (request: Parameters<typeof session.rpcHandlerManager.handleRequest>[0]) =>
    await session.rpcHandlerManager.handleRequest(request, undefined, 'local_session_channel'));
  const retireLocalRunner = await registerLocalSessionRpcTarget({ sessionId,
    credentialToken: restricted ? principal.token : runnerCredentialToken,
    rpcCalls: false, admittedStarts: restricted ? { reviewAccountId: 'requester' } : true, readTrustedCaller: async () => daemonBirth,
    handleRequest: handleLocalRequest, cancelRequest: requestId => session.rpcHandlerManager.cancelTransportRequest(requestId),
  });
  onTestFinished(retireLocalRunner);
  const remoteSessionRpc = vi.spyOn(socketTransport, 'withUserScopedRpcSocket').mockImplementation(async () => {
    throw new Error('Foreign Session runtime is not registered for owner-only socket RPC');
  });
  const start = (instructions: string, selection?: typeof teamSelection) => session.rpcHandlerManager.handleRequest({ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
    callerAuthority: 'present_user', params: { intent: 'delegate', backendTarget: target, instructions,
      ...(selection ? { teamCredentialModel: selection } : {}),
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' } });
  if (restricted) {
    const task = 'Answer using the model lent to this Restricted Session.';
    const requestedStart = ExecutionRunStartRequestSchema.parse({ intent: 'delegate', backendTarget: target, instructions: task,
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      notifyParentOnCompletion: false });
    const response = await session.rpcHandlerManager.handleRequest({
      method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1}`,
      params: { runId: null, resume: false, start: requestedStart }, callerAuthority: 'present_user',
      authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' },
    }, undefined, 'authenticated_home_socket');
    expect(response).toMatchObject({ ok: true, created: true });
    const started = ExecutionRunStartResponseSchema.parse(response);
    await vi.waitFor(() => expect(manager?.getPublic(started.runId),
      JSON.stringify({ run: manager?.getPublic(started.runId), runAuthority, daemonFailures }))
      .toMatchObject({ status: 'succeeded' }), { timeout: 10_000 });
    expect(manager?.get(started.runId)).toMatchObject({ summary: 'FOREIGN_TEAM_NATIVE_CHILD_ANSWER',
      launch: { selectionSource: 'inherited', teamCredentialModel: teamSelection } });
    const readRun = (sessionOwner: boolean) => session.rpcHandlerManager.handleRequest({
      method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_GET}`,
      params: { runId: started.runId }, callerAuthority: 'present_user',
      authorization: { kind: 'session.write', sessionId, ...(sessionOwner ? { authority: 'sessionOwner' } : {}) },
      ...(sessionOwner ? {} : { machineAdmission: { actorAccountId: 'custodian', custodianAccountId: 'custodian',
        machineId: 'machine', installationId: f.installation.installationId, role: 'manage', encryptionMode: 'plain' } }),
    }, undefined, 'authenticated_home_socket');
    expect(await readRun(true)).toMatchObject({ run: { runId: started.runId, status: 'succeeded' } });
    expect(await readRun(false)).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
    expect(await readFile(join(cwd, 'foreign-native-tasks.jsonl'), 'utf8')).toContain(task);
    const nativeOpens = (await readFile(join(cwd, 'foreign-native-opens.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(nativeOpens).toEqual(expect.arrayContaining([expect.objectContaining({
      model: teamSelection.modelId,
      nativeHome: resolveConnectedServiceMaterializedRootDir({
        baseDir: join(f.directory, 'connected-services'), agentId, materializationKey: started.runId,
      }),
    })]));
    expect(runAuthority).toEqual([expect.objectContaining({ status: 'current', requestingAccountId: 'requester' })]);
    expect(foreignAuthority).toEqual([{ status: 'not_current', reason: 'identity_mismatch' }]);
    expect(remoteSessionRpc).not.toHaveBeenCalled();
    return;
  }
  const turn = createNativeAgentSessionOperations({ async send() { return { status: 'admitted' }; }, watch: () => ({ dispose() {} }), dispose() {} },
    sessionId, undefined, undefined, undefined, undefined, undefined, {
      context: {} as AgentSessionRuntimeContext, cwd, connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
  await turn.sendTurnPrompt('Use a helper for my task.', {
    localId: 'message-helper', turnId: 'turn-helper', userMessageSeq: 1, userMessageSeqs: [1],
    agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
    actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({ requestRef: 'message-helper',
      persona: { serverId: 'session-home', sessionId }, messageRole: 'user', origin: null,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'requester', sessionRelationship: 'owner' } }),
  });
  const readRoleSources = createRoleSourceReader({ readPluginRoles: () => [] });
  const roles = createSessionRoleContext({ readMetadata: () => session.getMetadataSnapshot(), readRoleSources, readAppliedChildSelection,
    readOrganization: async () => ({ manager: null, origin: null }), readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }) });
  const tools = createHappierMcpServer(applyRunnerMcpSessionContext(session, {
    getSessionRoleContext: () => roles, readRoleSources,
    getBackendTarget: () => parseBackendTargetKeyV2(teamSelection.agentTargetKey), getPermissionMode: () => 'yolo',
    getActiveTurnAdmissionWitness: () => turn.readActiveTurnAdmissionWitness?.() ?? null,
    getActiveTurnPermissionWitness: () => turn.readActiveTurnAdmissionWitness?.() ?? null,
    getRuntimeLifetimeSignal: () => controlLifetime.signal,
  }), { authorityScope: 'account', credentials: f.bootstrap.credentials, sessionCredentials: f.bootstrap.credentials });
  const client = new Client({ name: 'foreign-team-session-agent', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await tools.mcp.connect(serverTransport);
  await client.connect(clientTransport);
  onTestFinished(async () => {
    await client.close();
    await tools.mcp.close();
    await turn.resetOrDisposeRuntime();
  });
  const call = async (actionId: string, input: unknown) => {
    const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: { actionId, input } }));
    const content = reply.content.find(row => row.type === 'text');
    if (content?.type !== 'text') throw new Error('Missing tool response');
    expect(reply.isError, content.text).not.toBe(true);
    return JSON.parse(content.text) as unknown;
  };

  // Supply a qualified readback through the same parent boundary. The requester
  // runner must refuse a Connected Account route for which it has no launch service.
  const nativeOpensBeforeRefusal = await readFile(join(cwd, 'foreign-native-opens.jsonl'), 'utf8');
  parentUsesConnectedAccount = true;
  const refused = ExecutionRunStartResponseSchema.parse(
    await start('Answer using the inherited Connected Account model.'),
  );
  await vi.waitFor(() => expect(manager?.getPublic(refused.runId)).toMatchObject({
    status: 'failed',
    resolvedSelection: { source: 'inherited', modelSelection: connectedAccountSelection },
    error: { code: 'provider_authorization_changed' },
  }), { timeout: 10_000 });
  expect(await readFile(join(cwd, 'foreign-native-opens.jsonl'), 'utf8')).toBe(nativeOpensBeforeRefusal);
  parentUsesConnectedAccount = false;

  ambientPurposeUnavailable = true;
  const explicit = ExecutionRunStartResponseSchema.parse(await start('Answer using the explicit Team model.', teamSelection));
  await vi.waitFor(() => expect(manager?.getPublic(explicit.runId),
    JSON.stringify({ run: manager?.getPublic(explicit.runId), runAuthority, daemonFailures }))
    .toMatchObject({ status: 'succeeded' }), { timeout: 10_000 });
  expect(remoteSessionRpc).not.toHaveBeenCalled();
  expect(manager?.get(explicit.runId)).toMatchObject({ summary: 'FOREIGN_TEAM_NATIVE_CHILD_ANSWER',
    launch: { selectionSource: 'explicit', teamCredentialModel: teamSelection } });
  expect(manager?.getPublic(explicit.runId)?.connectedServicesDefaultWarning).toMatchObject({
    reason: 'connected_account_purpose_catalog_unavailable',
  });
  expect(ambientPurposeReads.length).toBeLessThanOrEqual(1);

  const task = 'Answer using the inherited Team model.';
  const started = await call('execution.run.start', { intent: 'delegate', backendTarget: target, instructions: task,
    permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', waitForCompletion: true });
  expect(started, JSON.stringify({ started, daemonFailures })).toMatchObject({ runId: expect.any(String) });
  const run = ExecutionRunStartResponseSchema.parse(started);
  expect(run.wait).toMatchObject({ ok: true, status: 'succeeded' });
  expect(JSON.stringify(run.wait)).toContain('FOREIGN_TEAM_NATIVE_CHILD_ANSWER');
  expect(await readFile(join(cwd, 'foreign-native-tasks.jsonl'), 'utf8')).toContain(task);
  await vi.waitFor(() => expect(manager?.getPublic(run.runId), JSON.stringify(manager?.getPublic(run.runId))).toMatchObject({ status: 'succeeded' }), { timeout: 10_000 });
  expect(manager?.get(run.runId)).toMatchObject({ summary: 'FOREIGN_TEAM_NATIVE_CHILD_ANSWER',
    launch: { selectionSource: 'inherited', teamCredentialModel: teamSelection } });

  const delegatedTask = 'Check the decision as a delegate with the inherited Team model.';
  const delegated = await call('subagents.delegate.start', { backendTargetKeys: [teamSelection.agentTargetKey],
    instructions: delegatedTask, permissionMode: 'read_only' });
  expect(delegated).toMatchObject({ results: [{ ok: true, result: { runId: expect.any(String) } }] });
  const delegatedRun = ExecutionRunStartResponseSchema.parse((delegated as { results: { result: unknown }[] }).results[0]?.result);
  const delegatedAnswer = await call('execution.run.wait', { runId: delegatedRun.runId });
  expect(delegatedAnswer).toMatchObject({ ok: true, status: 'succeeded' });
  expect(JSON.stringify(delegatedAnswer)).toContain('FOREIGN_TEAM_NATIVE_CHILD_ANSWER');
  expect(await readFile(join(cwd, 'foreign-native-tasks.jsonl'), 'utf8')).toContain(delegatedTask);

  expect(runAuthority).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({
    status: 'current', requestingAccountId: 'requester',
  })));
  expect(foreignAuthority).toEqual(Array.from({ length: 3 }, () => ({
    status: 'not_current', reason: 'identity_mismatch',
  })));
  const expectedOpen = { resourceId: teamSelection.resourceId, teamId: teamSelection.teamId,
    expectedResourceRevision: teamSelection.expectedResourceRevision, deliveryMode: teamSelection.deliveryMode,
    agentTargetKey: teamSelection.agentTargetKey, modelId: teamSelection.modelId };
  expect(opens).toEqual([
    expect.objectContaining(expectedOpen),
    expect.objectContaining({ ...expectedOpen, consumer: { kind: 'execution_run', executionRunId: explicit.runId } }),
    expect.objectContaining({ ...expectedOpen, consumer: { kind: 'execution_run', executionRunId: run.runId } }),
    expect.objectContaining({ ...expectedOpen, consumer: { kind: 'execution_run', executionRunId: delegatedRun.runId } }),
  ]);
  const nativeOpens = (await readFile(join(cwd, 'foreign-native-opens.jsonl'), 'utf8')).trim().split('\n').map(row => JSON.parse(row));
  expect(nativeOpens).toEqual(Array.from({ length: 4 }, () => ({ model: teamSelection.modelId })));
  const countTransportReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) => {
    const path = new URL(String(url)).pathname;
    return path === '/v1/account/encryption/currentness' || path === `/v2/sessions/${sessionId}`;
  }).length;
  const transportReadsBeforeAuthority = countTransportReads();
  const rpcReadsBeforeAuthority = handleLocalRequest.mock.calls.length;
  for (let observation = 0; observation < 2; observation += 1) {
    const terminal = await daemon.resolveExecutionRunLiveBrokerAuthority({ sessionId, requestingAccountId: 'requester',
      executionRunId: run.runId, expectedOccurrenceId: null });
    // The launch-time current answer must not survive the native Run's completion.
    expect(terminal).toMatchObject({ status: 'not_current' });
  }
  expect(handleLocalRequest.mock.calls).toHaveLength(rpcReadsBeforeAuthority + 2);
  // Broker observations need fresh Run authority, not a fresh Session record or
  // encryption witness after the tracked runner's RPC context was admitted.
  expect(countTransportReads()).toBe(transportReadsBeforeAuthority);
  const readsBeforeRefusal = handleLocalRequest.mock.calls.length;
  const wrongRecipient = await daemon.resolveExecutionRunLiveBrokerAuthority({ sessionId, requestingAccountId: 'another-account',
    executionRunId: run.runId, expectedOccurrenceId: null });
  expect(SessionExecutionRunBrokerAuthorityResponseV1Schema.parse(wrongRecipient)).toEqual({ status: 'not_current', reason: 'identity_mismatch' });
  expect(handleLocalRequest.mock.calls).toHaveLength(readsBeforeRefusal);

  brokerResourceAvailable = false;
  const revoked = ExecutionRunStartResponseSchema.parse(await call('execution.run.start', { intent: 'delegate', backendTarget: target,
    instructions: 'Try using the same Team model after revocation.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
    runClass: 'bounded', ioMode: 'request_response', waitForCompletion: true }));
  expect(revoked.wait).toMatchObject({ ok: true, status: 'failed', result: { run: { error: { code: 'resource_unavailable' } } } });
  expect(runAuthority).toHaveLength(4);
  expect(opens).toHaveLength(4);
  expect((await readFile(join(cwd, 'foreign-native-opens.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(4);
  // The Session's process is gone while the daemon still lists the Session.
  await retireLocalRunner();
  const askForRun = () => resolveDaemonExecutionRunBrokerAuthority({ v: 1, requestNonce: '22222222-2222-4222-8222-222222222222',
    serverIdentityId: homeIdentityId, requestingAccountId: 'requester', workerMachineId: 'machine',
    executionRunId: run.runId, expectedOccurrenceId: null }, {
    currentIdentity: { serverIdentityId: homeIdentityId, machineId: 'machine' }, listMarkers: listExecutionRunMarkers,
    resolveLiveAuthority: async request => await daemon.resolveExecutionRunLiveBrokerAuthority({ ...request, sessionId }),
  });
  await expect(askForRun()).resolves.toMatchObject({ status: 'not_current', reason: 'runtime_unavailable' });
}, 180_000);
