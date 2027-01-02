import axios, { AxiosHeaders } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTION_OPERATION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/operations/v1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { EncryptionCapabilitiesSchema } from '@happier-dev/protocol/features/payload/capabilities/encryptionCapabilities';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import {
  TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1,
  TeamCredentialResourceDiscoverInputV1Schema,
  TeamCredentialResourceDiscoveryPageV1Schema,
  TeamCredentialResourceEntitledPageV1Schema,
} from '@happier-dev/protocol/teams/credentials/resourceV1';
import { matchesTeamCredentialProviderApplicationV1, type TeamCredentialProviderApplicationV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { encodeBase64 } from '@/api/encryption';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { prepareSessionTeamCredentialLaunch } from '@/daemon/startup/prepareSessionTeamCredentialLaunch';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { readSessionTeamCredentialApplications } from '@/session/services/sessionTeamCredentialProviderCatalog';
import { ConnectedAccountCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionCreationTargetPreparationRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import {
  ActionOperationGetV1ResponseSchema,
  ActionOperationSnapshotV1Schema,
  FeaturesResponseSchema,
  NO_TEAM_CAPABILITIES_V1,
  resolveTeamAdmissionProjectionV1,
  TeamSummaryV1Schema,
  type ActionOperationSnapshotV1,
} from '@happier-dev/protocol';
import * as persistence from '@/persistence';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { WorkflowRuntimeInterruption } from './coordinator';
import { createWorkflowInvocationRecoveryObserver } from './invocationRecoveryObserver';
import { createProductionFreshWorkflowSessionConversation, createProductionWorkflowSessionStepExecutor } from './sessionStepExecutor';
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { WORKFLOW_STEP_STOPPED_WITH_DAEMON } from './stepExecution';
import { createAdmittedFreshWorkflowSessionConversation, createAdmittedWorkflowSessionHost, runAdmittedObservedWorkflowSessionStartup } from './workflowSessionStartup.testkit';
import { createWorkflowRunMachineTransport } from './workflowMachineTransport';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
import { createWorkflowRemoteSessionStartup } from './workflowRemoteSessionStartup';


function makeToken(accountId: string): string {
  return `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSnapshot(params: Readonly<{
  operationId: string;
  requestId: string;
  machineId: string;
  state: ActionOperationSnapshotV1['state'];
  revision?: number;
  result?: unknown;
  error?: { errorCode: string; error: string };
  progress?: ActionOperationSnapshotV1['progress'];
  setupReview?: ActionOperationSnapshotV1['setupReview'];
  domainRef?: ActionOperationSnapshotV1['domainRef'];
}>): ActionOperationSnapshotV1 {
  const terminal = params.state === 'succeeded' || params.state === 'failed' || params.state === 'cancelled';
  return ActionOperationSnapshotV1Schema.parse({
    version: 1,
    operationId: params.operationId,
    revision: params.revision ?? 1,
    requestId: params.requestId,
    actionId: 'session.spawn_new',
    title: 'Spawn session',
    scope: { accountId: 'account-opt-2-non-ok', machineId: params.machineId },
    state: params.state,
    cancellation: 'supported',
    createdAt: 1_000,
    ...(params.state !== 'accepted' ? { startedAt: 1_001 } : {}),
    ...(terminal ? { settledAt: 1_002 } : {}),
    ...(params.result !== undefined ? { result: params.result } : {}),
    ...(params.error !== undefined ? { error: params.error } : {}),
    ...(params.progress !== undefined ? { progress: params.progress } : {}),
    ...(params.setupReview !== undefined ? { setupReview: params.setupReview } : {}),
    ...(params.domainRef !== undefined ? { domainRef: params.domainRef } : {}),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetInMemoryAccountSettingsContextForTests();
  resetActiveAccountSettingsSnapshotForTests();
});

function installFreshStartupSuccessBoundaries(credentials: persistence.StoredCredentials,
  prepareAtMachine: (options: ReturnType<typeof SpawnDaemonSessionRequestSchema.parse>) => Promise<ReturnType<typeof SpawnDaemonSessionRequestSchema.parse>> = async options => options,
  sessionIdFor = (_options: ReturnType<typeof SpawnDaemonSessionRequestSchema.parse>) => 'session-created-1',
  encryption?: NonNullable<ReturnType<typeof FeaturesResponseSchema.parse>['capabilities']>['encryption']) {
  const metadataBySessionId = new Map<string, ReturnType<typeof buildCommittedLaunchMetadata>>();
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
  const readyFeatures = FeaturesResponseSchema.parse({
    features: {},
    capabilities: { serverIdentity: { serverIdentityId: 'server-identity-1' }, ...(encryption ? { encryption } : {}) },
  });
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url);
    if (url.pathname === '/v1/features/authenticated' || url.pathname === '/v1/features') {
      return new Response(JSON.stringify(readyFeatures), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 200 });
  }));
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(input), []) };
    if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
      return {
        status: 200,
        data: {
          status: 'listed',
          rows: [{ key: 'role-overrides', revision: 1, content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } }],
        },
      };
    }
    if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === '/v1/account/entity-rows/connected-accounts/purposes') {
      return {
        status: 200,
        data: ConnectedAccountCatalogRowReadResponseV1Schema.parse({
          status: 'present',
          revision: 1,
          content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } },
        }),
      };
    }
    const sessionMatch = /^\/v2\/sessions\/([^/]+)$/.exec(path);
    if (sessionMatch) {
      const sessionId = sessionMatch[1]!;
      const birthMetadata = metadataBySessionId.get(sessionId);
      return {
        status: 200,
        data: {
          session: createSessionRecordFixture({
            id: sessionId,
            encryptionMode: 'plain',
            metadata: JSON.stringify({ path: process.cwd(), host: 'fixture', ...birthMetadata }),
          }),
        },
      };
    }
    return { status: 404, data: { error: 'unsupported' } };
  });
  vi.spyOn(axios, 'post').mockImplementation(async input => {
    if (new URL(String(input)).pathname === '/v2/sessions/lookup-by-tags') {
      return { status: 200, data: { sessions: [] } };
    }
    throw new Error(`Unexpected Home mutation: ${String(input)}`);
  });
  vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname === '/v1/home/governance/get') {
      return { status: 200, data: HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }) };
    }
    return { status: 404, data: { error: 'unsupported' } };
  });

  const machineBoundary: typeof machineRpc.callExactMachineRpc = async ({ method, request }) => {
    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
      return {
        protocolVersion: 1,
        projection: {
          v: 2,
          generation: 1,
          familiesById: {},
          agentsById: {
            claude: {
              id: 'claude',
              title: 'Claude',
              capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
            },
          },
        },
      };
    }
    if (method === RPC_METHODS.CAPABILITIES_DETECT) {
      return {
        protocolVersion: 1,
        results: {
          'cli.claude': {
            ok: true,
            checkedAt: 1,
            data: {
              installed: true,
              version: null,
              latestVersion: null,
              update: { supported: false, command: null },
              signIn: { status: 'signedIn', loginSupport: 'unsupported' },
              platform: { supported: true },
              install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
              dependencies: [],
            },
          },
        },
      };
    }
    if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
      return prepareSessionCreationTarget({
        request: SessionCreationTargetPreparationRequestV1Schema.parse(request),
      });
    }
    if (method === RPC_METHODS.SPAWN_HAPPY_SESSION) {
      const parsed = await prepareAtMachine(SpawnDaemonSessionRequestSchema.parse(request));
      const sessionId = sessionIdFor(parsed);
      metadataBySessionId.set(sessionId, buildCommittedLaunchMetadata({
        options: parsed,
        directory: process.cwd(),
        accountSettings: {},
      }));
      return {
        type: 'success',
        sessionId,
        sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } },
      };
    }
    throw new Error(`Unexpected Machine method: ${method}`);
  };
  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(machineBoundary);
  vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(machineBoundary as typeof machineRpc.callMachineRpc);
}

describe('Workflow Session startup on the installed Account', () => {
  it('continues a Workflow try with the same Session after Home commits the birth and drops the reply', async () => {
    const { ApiClient } = await import('@/api/api');
    const { deriveWorkflowSessionCreationTag } = await import('@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1');
    const credentials = { token: makeToken('workflow-lost-birth-reply'), encryption: null };
    const api = await ApiClient.create(credentials);
    const serverId = 'server-1';
    const machineId = 'machine-1';
    const runId = 'lost-birth-reply-run';
    const creationKey = 'workflow:lost-birth-reply:build';
    const sessionId = 'session-accepted-before-reset';
    const tag = deriveWorkflowSessionCreationTag(serverId, runId, creationKey);
    const requests: unknown[] = [];
    const births = new Map<string, string>();
    installFreshStartupSuccessBoundaries(credentials, async request => {
      expect(request.sessionCreationTag).toBe(tag);
      const session = await api.getOrCreateSession({
        tag: request.sessionCreationTag!,
        metadata: buildCommittedLaunchMetadata({ options: request, directory: process.cwd(), accountSettings: {} }),
        state: null,
      });
      expect(session?.id).toBe(sessionId);
      return request;
    }, () => sessionId, EncryptionCapabilitiesSchema.parse({
      storagePolicy: 'plaintext_only', allowAccountOptOut: false, defaultAccountMode: 'plain',
    }));
    const otherPosts = vi.mocked(axios.post).getMockImplementation()!;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      if (new URL(String(url)).pathname !== '/v1/sessions') return otherPosts(url, body, config);
      expect(body).toMatchObject({ tag });
      if (!isRecord(body) || typeof body.tag !== 'string') throw new Error('Expected a tagged Session birth request');
      requests.push(body);
      if (!births.has(body.tag)) {
        births.set(body.tag, sessionId);
        throw Object.assign(new Error('Connection reset after Session commit'), { isAxiosError: true, code: 'ECONNRESET' });
      }
      const sharedMetadata = isRecord(body.sharedMetadata) ? body.sharedMetadata.ciphertext : undefined;
      return { status: 200, data: { created: false, organizationPlacement: { folderId: null, tagIds: [] }, session: {
        id: births.get(body.tag), seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
        encryptionMode: 'plain', metadata: sharedMetadata ?? body.metadata,
        ownerMetadata: body.ownerMetadata, metadataLayoutVersion: 1, metadataVersion: 1,
        agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
      } } };
    });

    const create = createAdmittedFreshWorkflowSessionConversation({ credentials, serverId, machineId,
      machineAdmissionTransport: vi.fn(), workDepth: 0, originRunId: runId });
    const result = await create({ creationKey,
      selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      workspace: { machineId, directory: process.cwd(), checkoutRootPath: process.cwd() },
    });
    expect(result.sessionId).toBe(sessionId);
    expect([...births]).toEqual([[tag, sessionId]]);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
  });

  it('admits a Workflow’s explicit Team model through the ordinary Session start', async () => {
    const credentials = { token: makeToken('own-workflow-account'), encryption: null };
    const machineId = 'machine-1';
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
    const pick = { kind: 'team_credential_provider_model', agentTargetKey, teamId: 'team-own-workflow', resourceId: 'team-model',
      expectedResourceRevision: 7, deliveryMode: 'brokered', modelId: 'claude-sonnet' } as const;
    const { kind: _kind, ...ref } = pick;
    const modelSelection = { v: 2, updatedAt: 1, ref: { source: 'team_resource', ...ref } } as const;
    const admittedPicks: unknown[] = [];
    const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
      pluginIds: ['happier.agent.claude', 'happier.provider.openrouter'],
    } });
    const { lease } = runtime;
    try {
      installFreshStartupSuccessBoundaries(credentials, async options => {
        const { homeDomainAction, privateLabelOpen } = createAccountServerActionDeps({ credentials, token: credentials.token });
        const admitted = await prepareSessionTeamCredentialLaunch({ options, agentId: 'claude', agentTargetKey, executionMachineId: machineId,
          lease, homeDomainAction, privateLabelOpen });
        admittedPicks.push(admitted.teamModelRow?.selection);
        return SpawnDaemonSessionRequestSchema.parse(admitted.options);
      });
      const postHome = vi.mocked(axios.post).getMockImplementation()!;
      vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
        const availability = readBundledPluginAvailabilityHttpFixture(new URL(String(url)).pathname, body);
        return availability ? { status: 200, data: availability } : postHome(url, body, config);
      });
      const application = readSessionTeamCredentialApplications({ agentId: 'claude', agentTargetKey, lease })
        .find((candidate): candidate is TeamCredentialProviderApplicationV1 => !('kind' in candidate));
      if (!application) throw new Error('Expected Claude to declare a compatible Team Provider');
      const resource = {
        id: pick.resourceId, teamId: pick.teamId, displayName: null, sourceOwnerDisplayName: null,
        resourceRevision: pick.expectedResourceRevision, recoveryAction: null, readiness: { kind: 'available' },
        mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
        sourcePresentation: { kind: 'provider', provider: null },
        providerModels: [{
          selection: pick, application, descriptor: { id: pick.modelId, name: 'Team Sonnet' },
          sourceRevision: 'home-catalog', availability: 'available',
          sourceFacts: {
            endpoint: { id: application.endpointTemplateId, protocol: application.protocol, capabilities: {
              streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported',
            } },
            credential: { kind: 'apiKey', required: true, slotId: 'apiKey', transports: [{
              id: 'api-key', protocols: [application.protocol], uses: ['runtime'],
              destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' },
            }] },
          },
        }],
      };
      const entitledPath = bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', { teamId: pick.teamId }).path;
      const home = vi.mocked(axios.request).getMockImplementation()!;
      const catalogErrors: unknown[] = [];
      vi.mocked(axios.request).mockImplementation(async config => {
        const path = new URL(String(config.url)).pathname;
        if (path !== TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 && path !== entitledPath) return home(config);
        try {
          expect(AxiosHeaders.from(config.headers as never).get('Authorization')).toBe(`Bearer ${credentials.token}`);
          if (path === entitledPath) return { status: 200, data: TeamCredentialResourceEntitledPageV1Schema.parse({
            resources: [resource], nextCursor: null,
          }) };
          const request = TeamCredentialResourceDiscoverInputV1Schema.parse(typeof config.data === 'string' ? JSON.parse(config.data) : config.data);
          expect(request).toMatchObject({ teamIds: [pick.teamId] });
          return { status: 200, data: TeamCredentialResourceDiscoveryPageV1Schema.parse({
            resources: [resource], nextCursor: null, failures: [],
            ...(request.applications ? { applicationPages: request.applications.map(query => ({
              resources: matchesTeamCredentialProviderApplicationV1(query, application) ? [resource] : [], nextCursor: null,
            })) } : {}),
          }) };
        } catch (error) {
          catalogErrors.push(error);
          throw error;
        }
      });
      const create = createAdmittedFreshWorkflowSessionConversation({ credentials, serverId: 'server-1', machineId,
        machineAdmissionTransport: vi.fn(), workDepth: 0, originRunId: 'own-workflow' });
      const outcome = await create({ creationKey: 'workflow:own-workflow:step', selection: { agentTarget, modelSelection },
        workspace: { machineId, directory: process.cwd(), checkoutRootPath: process.cwd() },
      }).catch((error: unknown) => error);
      expect(catalogErrors).toEqual([]);
      expect(outcome).toMatchObject({ sessionId: 'session-created-1' });
      expect(admittedPicks).toEqual([pick]);
    } finally {
      await runtime.dispose();
    }
  });
});

describe('workflowSessionStartup observation and pre-spawn concurrency contracts', () => {
  it.each(['reset', 'restart marker', 'plain 500', 'named 503', 'withdrawn access', 'stop', 'service shutdown'] as const)(
    'handles signed authorization before the three builders are born (%s)', async scenario => {
    const accountId = 'three-builders-restarting-home';
    const credentials = { token: makeToken(accountId), encryption: null };
    const machineId = 'machine-1';
    const serverId = 'server-1';
    const runId = 'builders-run';
    const invocationIds = ['one', 'two', 'three'];
    const creationKeys = invocationIds.map(id => readWorkflowStepSessionCreationKey(runId, id));
    const births: unknown[] = [];
    installFreshStartupSuccessBoundaries(credentials, async request => {
      births.push(request.sessionCreationTag);
      return request;
    }, () => `builder-session-${births.length}`);
    type State = ReturnType<import('@/api/client/retryHomeOperation').HomeReadConnection['read']>;
    let state: State = { phase: 'offline' };
    const listeners = new Set<(next: State) => void>();
    const homeReadConnection = {
      read: () => state,
      subscribe(listener: (next: State) => void) {
        listeners.add(listener);
        listener(state);
        return () => { listeners.delete(listener); };
      },
    };
    const installationId = 'installation-1';
    const { installationKeyPairFixture } = await import('../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit');
    const installationKeys = installationKeyPairFixture(new Uint8Array(32));
    const { API_TOKEN_FULL_GRANT_V1, ExternalActionExecutionAuthorizationV1Schema } = await import('@happier-dev/protocol');
    const { bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } = await import('@happier-dev/protocol/actions/externalActionApi');
    const { default: credentialAxios } = await import('@/api/client/credentialAxios');
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-workflow-root', binding: {
      serverIdentityId: serverId, accountId, principalId: accountId, credentialId: 'token-1', grant: API_TOKEN_FULL_GRANT_V1,
      custodianAccountId: accountId, machineId, installationId, actionId: 'workflow.run.start', requestId: 'run-request',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId }, admittedMachineRole: 'manage',
    } });
    const stop = new AbortController();
    const drain = createDaemonAdmissionDrain();
    const reconnect = () => {
      state = { phase: 'online', lastConnectedAt: 2 };
      listeners.forEach(listener => listener(state));
    };
    let failedAdmissionReads = 0;
    let admissionReadsAfterReconnect = 0;
    const regularPost = vi.mocked(axios.post).getMockImplementation()!;
    vi.spyOn(credentialAxios, 'post').mockImplementation(async (url, body, config) => {
      if (new URL(String(url)).pathname === bindExternalActionExecutionAuthorizationVerifyHttpPathV1('workflow.run.start')) {
        if (state.phase === 'offline') {
          if (++failedAdmissionReads === creationKeys.length) {
            if (scenario === 'stop') setImmediate(() => stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON));
            else if (scenario === 'service shutdown') setImmediate(() => {
              drain.beginShutdown();
              setImmediate(reconnect);
            });
            else if (scenario !== 'plain 500' && scenario !== 'named 503') setImmediate(reconnect);
          }
          if (scenario === 'plain 500') return { status: 500, data: {} };
          if (scenario === 'named 503') return { status: 503, data: { error: 'transaction_unavailable' } };
          if (scenario === 'restart marker') return { status: 503, data: { error: 'transaction_unavailable' },
            headers: { 'x-happier-retry-reason': 'server_restarting' } };
          throw Object.assign(new Error('Home stopped'), { code: 'ECONNRESET' });
        }
        admissionReadsAfterReconnect++;
        if (scenario === 'withdrawn access') return { status: 403, data: { error: 'credential_scope_denied' } };
        return { status: 200, data: { ok: true } };
      }
      return await regularPost(url, body, config);
    });
    const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId,
      supportsCoreCancellation: () => true });
    const { deriveWorkflowSessionCreationTag } = await import('@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1');
    const creationTags = creationKeys.map(key => deriveWorkflowSessionCreationTag(serverId, runId, key));
    const retainedStarts = new Map<string, ActionOperationSnapshotV1>();
    const hostShutdown = scenario === 'service shutdown' ? { shutdownSignal: drain.shutdownSignal } : {};
    const results = await Promise.allSettled(creationKeys.map((creationKey, index) => runAdmittedObservedWorkflowSessionStartup({
      creationKey, homeReadConnection,
      onObservation: async operation => { retainedStarts.set(creationKey, operation); },
      request: {
        credentials, serverId, machineId, directory: process.cwd(), spawnNonce: creationKey,
        signal: stop.signal,
        sessionCreationTag: creationTags[index],
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        machineAdmissionTransport: vi.fn(),
      },
    }, {
      ...hostShutdown, machineId, serverId, observeExecution: operations.observeExecution, rpcContext: {},
      sessionCreationInstallation: { installationId, privateKey: encodeBase64(installationKeys.secretKey, 'base64url') },
      transport: () => ({
        spawn: (request, options) => machineRpc.callExactMachineRpc({
          credentials, machineId, method: RPC_METHODS.SPAWN_HAPPY_SESSION, request, ...options,
        }),
        resolveSpawnSessionByNonce: async () => { throw new Error('No nonce fallback expected'); },
      }),
      observeOperation: (target, options) => operations.handlers.getV2({
        operationId: target.operationId,
        ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
        ...(options.includeSetupReview ? { includeSetupReview: true } : {}),
      }, options.signal ? { signal: options.signal } : undefined),
      cancelOperation: async target => operations.runner.cancel({ machineId, accountId }, target.operationId),
      cleanupOnFailure: async () => {},
    }, authorization)));
    expect(failedAdmissionReads).toBe(creationKeys.length);
    if (scenario === 'reset' || scenario === 'restart marker') {
      const starts = results.map(result => {
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      });
      expect(admissionReadsAfterReconnect).toBe(creationKeys.length);
      expect(births).toHaveLength(creationKeys.length);
      expect(births).toEqual(expect.arrayContaining(creationTags));
      expect(new Set(starts.map(result => result.sessionId)).size).toBe(creationKeys.length);
      for (const result of starts) expect(result.started).toMatchObject({ disposition: 'created' });
    } else {
      expect(births).toEqual([]);
      expect(admissionReadsAfterReconnect).toBe(scenario === 'withdrawn access' ? creationKeys.length : 0);
      for (const result of results) {
        expect(result.status).toBe('rejected');
        if (result.status !== 'rejected') continue;
        if (scenario === 'service shutdown') {
          expect(result.reason).toBeInstanceOf(WorkflowRuntimeInterruption);
        }
        if (scenario === 'plain 500' || scenario === 'named 503') {
          expect(result.reason).toMatchObject({ code: 'project_requester_home_unavailable' });
        }
      }
      if (scenario === 'service shutdown') {
        const creationKey = creationKeys[0];
        const retained = retainedStarts.get(creationKey);
        expect(retained?.state).toBe('running');
        const capacity = { kind: 'waiting_for_capacity' as const, poolId: '12345678-4321-4123-a987-123456789abc',
          blockers: [{ machineId, reason: 'machine_busy' as const }] };
        let waitedForRoom = false;
        const restarted = createAdmittedFreshWorkflowSessionConversation({ credentials, serverId, machineId,
          machineAdmissionTransport: vi.fn(), workDepth: 0, originRunId: runId,
          waitForPoolCapacity: async wait => {
            expect(wait).toEqual(capacity);
            expect(births).toEqual([]);
            waitedForRoom = true;
          } }, { installationId, privateKey: encodeBase64(installationKeys.secretKey, 'base64url') });
        const post = vi.mocked(axios.post).getMockImplementation()!;
        let lookupFailed = true;
        vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
          if (new URL(String(url)).pathname === '/v2/sessions/lookup-by-tags') {
            expect(body).toMatchObject({ tags: [creationTags[0]] });
            if (lookupFailed) throw Object.assign(new Error('Home stopped'), { code: 'ECONNRESET' });
            return { status: 200, data: { sessions: [] } };
          }
          return post(url, body, config);
        });
        const restart = {
          creationKey, retainedStartupOperationSnapshot: retained,
          retainedStartupOperation: { key: 'startup', operationId: retained!.operationId, serverId, machineId },
          selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
          workspace: { machineId, directory: process.cwd(), checkoutRootPath: process.cwd() },
          signal: new AbortController().signal,
        } as const;
        await expect(restarted({ ...restart, restartBeforeSpawn: true }))
          .rejects.toMatchObject({ code: 'workflow_startup_discovery_unavailable' });
        expect(births).toEqual([]);
        lookupFailed = false;
        await expect(restarted(restart)).rejects.toMatchObject({ code: 'workflow_startup_owner_absent' });
        expect(births).toEqual([]);
        const inputs: { sessionId: string; text: string }[] = [];
        const execute = createProductionWorkflowSessionStepExecutor({
          credentials, machineId, machineAdmissionTransport: vi.fn(), createFreshConversation: restarted,
          resolveSharedRunConversation: async () => null,
          resolveProducerConversation: async () => null,
          resolveExistingSessionConversation: async () => null,
          sessionInput: {
            enqueue: async ({ sessionId, text }) => {
              inputs.push({ sessionId, text });
              return { status: 'accepted', localId: 'first-builder-input' };
            },
            observe: async ({ sessionId, localId }) => ({
              ok: true, sessionId, localId, result: { kind: 'final_text', text: 'built' },
            }),
          },
        });
        const input = { text: 'Build the project', references: [], attachments: [] };
        await expect(execute({
          runId, step: { kind: 'step', id: 'build', document: input, input: [], result: { kind: 'text' } },
          invocation: {
            kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'build', scope: [] },
            attempt: '0', logicalInvocationRecordId: invocationIds[0], reason: { code: WORKFLOW_STEP_STOPPED_WITH_DAEMON },
            execution: { kind: 'action', actionId: 'session.spawn_new', actionRequestId: creationKey,
              localInputId: creationKey, input: { creationKey },
              awaitedOperations: [restart.retainedStartupOperation] },
            workspace: { descriptor: restart.workspace, sessionCreationKey: creationKey,
              poolWorkerStart: { startOrigin: 'automatic', poolId: capacity.poolId, minimumFreeMemoryPercent: 40 } },
            poolCapacityWait: capacity,
          },
          input: { ...input, values: [] }, execution: restart.selection, executionTarget: { kind: 'session' },
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' },
          workspace: restart.workspace, signal: restart.signal,
          beforeInputAdmission: async () => {}, onInputAccepted: async () => {},
          onPoolCapacityWait: async (wait, observe) => {
            expect(wait).toEqual(capacity);
            await observe?.();
          },
        })).resolves.toEqual({ kind: 'completed', result: 'built' });
        expect(waitedForRoom).toBe(true);
        expect(births).toEqual([creationTags[0]]);
        expect(inputs).toEqual([{ sessionId: 'builder-session-1', text: expect.stringContaining(input.text) }]);
      }
      if (scenario === 'stop') {
        expect(state.phase).toBe('offline');
        expect(listeners.size).toBe(0);
      }
    }
  });

  it.each(['returns', 'refuses the sign-in', 'stop', 'was never connected'] as const)(
    'starts a step once when the Home goes away while its account defaults are read and then %s', async outcome => {
    const credentials = { token: makeToken('defaults-while-home-is-away'), encryption: null,
      credentialProvenance: 'stored_session' as const };
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const machineId = 'machine-1';
    const serverId = 'server-1';
    const births: unknown[] = [];
    installFreshStartupSuccessBoundaries(credentials, async request => {
      births.push(request.sessionCreationTag);
      return request;
    });
    type State = ReturnType<import('@/api/client/retryHomeOperation').HomeReadConnection['read']>;
    let state: State = { phase: 'online', lastConnectedAt: 1 };
    const listeners = new Set<(next: State) => void>();
    const publish = (next: State) => { state = next; listeners.forEach(listener => listener(state)); };
    const homeReadConnection = {
      read: () => state,
      subscribe(listener: (next: State) => void) {
        listeners.add(listener);
        listener(state);
        return () => { listeners.delete(listener); };
      },
    };
    const stop = new AbortController();
    let reads = 0;
    const regularGet = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (input, config) => {
      if (new URL(String(input)).pathname === '/v1/account/entity-rows/connected-accounts/purposes' && ++reads === 1) {
        state = outcome === 'was never connected' ? { phase: 'idle' } : { phase: 'offline', lastConnectedAt: 1 };
        setImmediate(() => {
          if (outcome === 'was never connected') return;
          if (outcome === 'stop') stop.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          else publish(outcome === 'returns' ? { phase: 'online', lastConnectedAt: 2 }
            : { phase: 'auth_failed', lastConnectedAt: 1, failure: { code: 'unauthorized', retryable: false } });
        });
        throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
      }
      return await regularGet(input, config);
    });
    const deps = { credentials, serverId, machineId,
      machineAdmissionTransport: vi.fn(), workDepth: 0, originRunId: 'away-workflow' };
    const { sessionStartup } = createAdmittedWorkflowSessionHost(deps);
    const create = createAdmittedFreshWorkflowSessionConversation({ ...deps,
      sessionStartup: request => sessionStartup({ ...request, homeReadConnection }) });
    const result = await create({ creationKey: 'workflow:away-workflow:step',
      selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      workspace: { machineId, directory: process.cwd(), checkoutRootPath: process.cwd() }, signal: stop.signal,
    }).catch((error: unknown) => error);
    if (outcome === 'returns') {
      expect(result).toMatchObject({ sessionId: 'session-created-1' });
      expect(reads).toBe(2);
      expect(births).toHaveLength(1);
    } else {
      expect(result).not.toMatchObject({ sessionId: expect.anything() });
      expect(reads).toBe(1);
      expect(births).toEqual([]);
      if (outcome !== 'stop') {
        expect(result).toMatchObject({ code: 'connected_services_default_unavailable' });
      }
    }
    expect(listeners.size).toBe(0);
  });

  it.each(['stop', 'disconnect'] as const)('settles an admitted startup when the Workflow claim ends by %s', async reason => {
    const accountId = 'starting-reviewer-account';
    const credentials = { token: makeToken(accountId), encryption: null };
    installFreshStartupSuccessBoundaries(credentials);
    const machineId = 'machine-1';
    const serverId = 'server-1';
    const installationId = 'installation-1';
    const custodianAccountId = 'machine-custodian';
    const scope = { accountId, machineId };
    const machineAdmission = { actorAccountId: accountId, custodianAccountId, machineId, installationId,
      role: 'use' as const, encryptionMode: 'plain' as const };
    const operations = createHostActionOperationRuntime({ machineId, serverId, custodyBinding: { serverId, installationId },
      resolveAccountId: async () => custodianAccountId, generateOperationId: () => 'starting-reviewer',
      supportsCoreCancellation: () => true });
    const claim = new AbortController();
    const atProcess = createDeferred<void>();
    const processEnds = createDeferred<void>();
    const requesterTransport = createWorkflowRunMachineTransport({ runId: 'workflow-test', credentials, machineAdmission,
      requesterWorkAttributionV1: { accountId, machineId, serverId, installationId }, signal: claim.signal,
      isCurrent: async () => !claim.signal.aborted,
      boundary: { serverId, serverHttpBaseUrl: 'http://home', happyHomeDir: process.cwd(), getObservedServerIdentityId: () => null },
      transport: { machineId, invoke: async (_method, input, options) => operations.handlers.cancel(input, options?.rpcContext) } });
    const requestId = 'workflow:reviewer-start';
    try {
      const startup = runAdmittedObservedWorkflowSessionStartup({ creationKey: requestId, request: {
        credentials, serverId, machineId, directory: process.cwd(), spawnNonce: requestId, signal: claim.signal,
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }, machineAdmissionTransport: vi.fn(),
      } }, {
        serverId, machineId, observeExecution: operations.observeExecution, rpcContext: { machineAdmission },
        transport: () => ({ spawn: async () => {
          atProcess.resolve();
          await processEnds.promise;
          return { type: 'error', errorCode: 'CHILD_EXITED_BEFORE_WEBHOOK', errorMessage: 'The Agent process ended' };
        }, resolveSpawnSessionByNonce: async () => { throw new Error('No nonce fallback expected'); } }),
        observeOperation: (target, options) => operations.handlers.getV2({ operationId: target.operationId,
          ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
          ...(options.includeSetupReview ? { includeSetupReview: true } : {}) },
        { machineAdmission, signal: options.signal }),
        cancelOperation: target => requesterTransport.transport.invoke(ACTION_OPERATION_RPC_METHODS_V1.cancel,
          { operationId: target.operationId }),
        cleanupOnFailure: async () => {},
      });
      void startup.catch(() => {});
      await Promise.race([atProcess.promise, startup]);
      const terminal = operations.runner.waitForCompletion(scope, 'starting-reviewer');
      claim.abort(reason === 'stop' ? WORKFLOW_CANCEL_REQUESTED_ABORT_REASON : new Error('Machine disconnected'));
      processEnds.resolve();
      expect(await terminal).toMatchObject({ state: reason === 'stop' ? 'cancelled' : 'failed' });
    } finally {
      processEnds.resolve();
      await requesterTransport.dispose();
    }
  });

  it('skips duplicate initial action.operation.get RPC and redundant succeeded onObservation on fresh startup success', async () => {
    const credentials: persistence.StoredCredentials = { token: makeToken('account-opt-2-ok'), encryption: null };
    installFreshStartupSuccessBoundaries(credentials);

    const scope = { accountId: 'account-opt-2-ok', machineId: 'machine-1' };
    const operations = createHostActionOperationRuntime({
      machineId: scope.machineId,
      resolveAccountId: async () => scope.accountId,
      generateOperationId: () => 'op-fresh-success',
      supportsCoreCancellation: () => true,
    });
    const observeCalls: Array<{ waitForTerminal: boolean; includeSetupReview: boolean }> = [];
    const observations: ActionOperationSnapshotV1[] = [];

    const result = await runAdmittedObservedWorkflowSessionStartup({
      creationKey: 'workflow:opt2:success',
      request: {
        credentials,
        serverId: 'server-1',
        machineId: scope.machineId,
        directory: process.cwd(),
        spawnNonce: 'workflow:opt2:success',
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        machineAdmissionTransport: vi.fn(),
      },
      onObservation: async operation => {
        observations.push(operation);
      },
    }, {
      serverId: 'server-1',
      machineId: scope.machineId,
      observeExecution: operations.observeExecution,
      rpcContext: {},
      transport: () => ({
        spawn: (request, options) => machineRpc.callExactMachineRpc({
          credentials,
          machineId: scope.machineId,
          method: RPC_METHODS.SPAWN_HAPPY_SESSION,
          request,
          ...options,
        }),
        resolveSpawnSessionByNonce: async () => { throw new Error('No nonce fallback expected'); },
      }),
      observeOperation: async (target, options) => {
        observeCalls.push({ waitForTerminal: options.waitForTerminal, includeSetupReview: options.includeSetupReview });
        return operations.handlers.getV2({
          operationId: target.operationId,
          ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
          ...(options.includeSetupReview ? { includeSetupReview: true } : {}),
        }, options.signal ? { signal: options.signal } : undefined);
      },
      cancelOperation: async target => operations.runner.cancel(scope, target.operationId),
      cleanupOnFailure: async () => {},
    });

    expect(result).toMatchObject({ sessionId: 'session-created-1', started: { disposition: 'created', initialInput: { status: 'notRequested' } } });
    // Exactly 1 initial non-waiting read (before launch) + 1 terminal wait read;
    // 0 duplicate immediate read(false, false) RPCs.
    expect(observeCalls).toEqual([
      { waitForTerminal: false, includeSetupReview: false },
      { waitForTerminal: true, includeSetupReview: true },
    ]);
    // Exactly 1 onObservation call (initial retention before launch);
    // 0 duplicate initial observation and 0 redundant terminal 'succeeded' observation.
    expect(observations.map(entry => entry.state)).toEqual(['running']);
  });

  it('retains the startup refusal after an approval hold so a replacement daemon can recover it', async () => {
    const scope = { accountId: 'account-held-startup', machineId: 'machine-1' };
    const credentials: persistence.StoredCredentials = { token: makeToken(scope.accountId), encryption: null };
    installFreshStartupSuccessBoundaries(credentials);

    const serverId = 'server-1';
    const operationId = 'op-held-startup';
    const runId = 'run-1';
    const invocationId = 'step-1';
    const creationKey = `workflow:${runId}:${invocationId}`;
    const launchErrorCode = 'agent_cli_not_runnable';
    const observedHold = createDeferred<void>();
    const finishStartup = createDeferred<void>();
    const observations: ActionOperationSnapshotV1[] = [];
    const operations = createHostActionOperationRuntime({
      machineId: scope.machineId,
      resolveAccountId: async () => scope.accountId,
      generateOperationId: () => operationId,
      supportsCoreCancellation: () => true,
    });

    let launchResponse: ReturnType<typeof operations.observeExecution> | undefined;

    const startup = runAdmittedObservedWorkflowSessionStartup({
      creationKey,
      request: {
        credentials,
        serverId,
        machineId: scope.machineId,
        directory: process.cwd(),
        spawnNonce: creationKey,
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        machineAdmissionTransport: vi.fn(),
      },
      onObservation: async operation => {
        observations.push(operation);
        if (operation.state === 'running' && operation.progress?.kind === 'phase' && operation.progress.phase === 'waiting_for_approval') {
          observedHold.resolve();
        }
      },
    }, {
      serverId,
      machineId: scope.machineId,
      observeExecution: request => {
        launchResponse = operations.observeExecution(request);
        return launchResponse;
      },
      rpcContext: {},
      transport: operation => ({
        spawn: async () => {
          operation.operationProgress.update({
            phase: 'waiting_for_approval',
            label: 'Waiting for approval',
            approval: { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'machines.agents.install' },
          });
          await observedHold.promise;
          operation.operationProgress.update({ label: 'Continuing' });
          await finishStartup.promise;
          return {
            type: 'error',
            errorCode: 'SPAWN_FAILED',
            errorMessage: 'The Agent could not start',
            errorDetail: { kind: 'launch_error', code: launchErrorCode, message: 'The Agent could not start' },
          };
        },
        resolveSpawnSessionByNonce: async () => { throw new Error('No nonce fallback expected'); },
      }),
      observeOperation: async (target, options) => {
        // The launch reply can arrive before the terminal-only observation.
        const { sinceRevision } = options;
        if (options.waitForTerminal && !options.includeSetupReview && sinceRevision === undefined) await launchResponse;
        return operations.handlers.getV2({
          operationId: target.operationId,
          ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
          ...(options.includeSetupReview ? { includeSetupReview: true } : {}),
          ...(sinceRevision !== undefined ? { sinceRevision } : {}),
        }, options.signal ? { signal: options.signal } : undefined);
      },
      cancelOperation: async target => operations.runner.cancel(scope, target.operationId),
      cleanupOnFailure: async () => {},
    });
    const startupOutcome = expect(startup).rejects.toMatchObject({ code: launchErrorCode });
    try {
      await vi.waitFor(() => expect(observations).toContainEqual(expect.objectContaining({
        state: 'running', progress: expect.objectContaining({ label: 'Continuing' }),
      })));
    } finally {
      finishStartup.resolve();
      await startupOutcome;
    }
    await expect(launchResponse).resolves.toMatchObject({
      ok: true, result: { type: 'error', launchError: { code: launchErrorCode } },
    });
    expect(observations.filter(operation => operation.state === 'running'
      && operation.progress?.kind === 'phase' && operation.progress.phase === 'waiting_for_approval')).toHaveLength(1);

    const replacement = createHostActionOperationRuntime({
      machineId: scope.machineId,
      resolveAccountId: async () => scope.accountId,
      supportsCoreCancellation: () => true,
    });
    const target = { key: 'startup', serverId, machineId: scope.machineId, operationId };
    const recover = createWorkflowInvocationRecoveryObserver({
      credentials,
      machineId: scope.machineId,
      actionExecutor: { execute: async () => { throw new Error('Startup recovery does not launch another Action'); } },
      nativeActionOperations: {
        get: target => replacement.handlers.getV2({ operationId: target.operationId }),
        findSession: async () => null,
        cancel: async () => { throw new Error('Startup recovery does not cancel the original operation'); },
        wait: target => replacement.handlers.getV2({ operationId: target.operationId, waitForTerminal: true }),
      },
    });
    await expect(recover({
      progress: {
        kind: 'happier.workflow-progress.v1',
        blockKind: 'step',
        invocationPath: { blockId: 'step', scope: [] },
        attempt: '0',
        logicalInvocationRecordId: invocationId,
        execution: {
          kind: 'action',
          actionId: 'session.spawn_new',
          actionRequestId: creationKey,
          localInputId: creationKey,
          input: { creationKey },
          output: projectNativeJsonValueForTransport({ operation: observations.at(-1) }),
          awaitedOperations: [target],
        },
      },
      run: { id: runId, state: 'interrupted' },
      index: { id: invocationId, lifecycle: 'admitting' },
      terminalParent: false,
      cancellationRequested: false,
    })).resolves.toMatchObject({ kind: 'failed', code: launchErrorCode });
    expect(observations.filter(operation => operation.state === 'failed')).toHaveLength(1);
  });

  it.each([
    ['the folder check is cut off', RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT, () => {
      throw Object.assign(new Error('Machine transport closed'), { code: 'RPC_TRANSPORT_UNAVAILABLE' });
    }],
    ['the launch answers with a refusal', RPC_METHODS.SPAWN_HAPPY_SESSION, () => ({
      type: 'error', errorCode: 'CHILD_EXITED_BEFORE_WEBHOOK', errorMessage: 'The Agent process ended',
      errorDetail: { kind: 'launch_error', code: 'CHILD_EXITED_BEFORE_WEBHOOK', message: 'The Agent process ended' },
    })],
  ] as const)('ends a start the person stopped as cancelled when %s', async (_name, stoppedMethod, answer) => {
    const credentials: persistence.StoredCredentials = { token: makeToken('account-stopped-start'), encryption: null };
    installFreshStartupSuccessBoundaries(credentials);
    const machineId = 'machine-1';
    const stop = new AbortController();
    const boundary = vi.mocked(machineRpc.callExactMachineRpc).getMockImplementation()!;
    const stopping: typeof machineRpc.callExactMachineRpc = async request => {
      if (request.method !== stoppedMethod) return await boundary(request);
      stop.abort();
      return answer();
    };
    vi.mocked(machineRpc.callExactMachineRpc).mockImplementation(stopping);
    vi.mocked(machineRpc.callMachineRpc).mockImplementation(stopping as typeof machineRpc.callMachineRpc);
    let settled: unknown;
    const host: Parameters<typeof runAdmittedObservedWorkflowSessionStartup>[1] = {
      serverId: 'server-1',
      machineId,
      observeExecution: (async (args: Parameters<typeof host.observeExecution>[0]) => {
        settled = await args.execute({
          operationAcceptance: { operationId: 'op-stopped' }, signal: stop.signal,
        } as Parameters<typeof args.execute>[0]);
        return settled;
      }) as typeof host.observeExecution,
      rpcContext: {},
      transport: () => ({
        spawn: (request, options) => machineRpc.callExactMachineRpc({
          credentials, machineId, method: RPC_METHODS.SPAWN_HAPPY_SESSION, request, ...options,
        }),
        resolveSpawnSessionByNonce: async () => { throw new Error('No nonce fallback expected'); },
      }),
      observeOperation: async () => ActionOperationGetV1ResponseSchema.parse({ kind: 'found', operation: makeSnapshot({
        operationId: 'op-stopped', requestId: 'workflow:stopped', machineId,
        state: settled === undefined ? 'running' : 'cancelled', revision: settled === undefined ? 1 : 2,
      }) }),
      cancelOperation: async () => ({ ok: true }),
      cleanupOnFailure: async () => {},
    };

    await expect(runAdmittedObservedWorkflowSessionStartup({
      creationKey: 'workflow:stopped',
      request: {
        credentials, serverId: 'server-1', machineId, directory: process.cwd(), spawnNonce: 'workflow:stopped',
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        machineAdmissionTransport: vi.fn(),
      },
    }, host)).rejects.toBeDefined();
    await expect.poll(() => settled).toMatchObject({ result: { type: 'error', code: 'cancelled' } });
  });

  it('still emits onObservation for failed, cancelled, setupReview, and waiting_for_approval startup states', async () => {
    const credentials: persistence.StoredCredentials = { token: makeToken('account-opt-2-non-ok'), encryption: null };
    installFreshStartupSuccessBoundaries(credentials);
    const machineId = 'machine-1';

    const runScenario = async (params: Readonly<{
      creationKey: string;
      operationId: string;
      readSnapshots: ActionOperationSnapshotV1[];
      executeResult?: { ok: true; result: unknown } | { ok: false; errorCode: string; error: string };
    }>) => {
      const observations: ActionOperationSnapshotV1[] = [];
      const observeCalls: Array<{ waitForTerminal: boolean; includeSetupReview: boolean }> = [];
      let readIndex = 0;

      const host: Parameters<typeof runAdmittedObservedWorkflowSessionStartup>[1] = {
        serverId: 'server-1',
        machineId,
        observeExecution: (async (args: Parameters<typeof host.observeExecution>[0]) => {
          const controller = new AbortController();
          await args.execute({
            operationAcceptance: { operationId: params.operationId },
            signal: controller.signal,
          } as Parameters<typeof args.execute>[0]);
          return params.executeResult ?? { ok: true, result: { sessionId: 'session-after-hold' } };
        }) as typeof host.observeExecution,
        rpcContext: {},
        transport: () => ({
          spawn: (request, options) => machineRpc.callExactMachineRpc({
            credentials,
            machineId,
            method: RPC_METHODS.SPAWN_HAPPY_SESSION,
            request,
            ...options,
          }),
          resolveSpawnSessionByNonce: async () => { throw new Error('No nonce fallback expected'); },
        }),
        observeOperation: async (_target, options) => {
          observeCalls.push({ waitForTerminal: options.waitForTerminal, includeSetupReview: options.includeSetupReview });
          const snapshot = params.readSnapshots[Math.min(readIndex++, params.readSnapshots.length - 1)]!;
          return ActionOperationGetV1ResponseSchema.parse({ kind: 'found', operation: snapshot });
        },
        cancelOperation: async () => ({ ok: true }),
        cleanupOnFailure: async () => {},
      };

      const promise = runAdmittedObservedWorkflowSessionStartup({
        creationKey: params.creationKey,
        request: {
          credentials,
          serverId: 'server-1',
          machineId,
          directory: process.cwd(),
          spawnNonce: params.creationKey,
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
          backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
          machineAdmissionTransport: vi.fn(),
        },
        onObservation: async operation => {
          observations.push(operation);
        },
      }, host);

      return { promise, observations, observeCalls };
    };

    // 1. failed state
    const failedRun = await runScenario({
      creationKey: 'workflow:opt2:failed',
      operationId: 'op-failed',
      readSnapshots: [
        makeSnapshot({ operationId: 'op-failed', requestId: 'workflow:opt2:failed', machineId, state: 'running', revision: 1 }),
        makeSnapshot({
          operationId: 'op-failed',
          requestId: 'workflow:opt2:failed',
          machineId,
          state: 'failed',
          revision: 2,
          error: { errorCode: 'spawn_failed', error: 'Spawn failed' },
        }),
      ],
    });
    await expect(failedRun.promise).rejects.toMatchObject({ code: 'spawn_failed' });
    expect(failedRun.observeCalls).toEqual([
      { waitForTerminal: false, includeSetupReview: false },
      { waitForTerminal: true, includeSetupReview: true },
    ]);
    expect(failedRun.observations.map(entry => entry.state)).toEqual(['running', 'failed']);

    // 2. cancelled state
    const cancelledRun = await runScenario({
      creationKey: 'workflow:opt2:cancelled',
      operationId: 'op-cancelled',
      readSnapshots: [
        makeSnapshot({ operationId: 'op-cancelled', requestId: 'workflow:opt2:cancelled', machineId, state: 'running', revision: 1 }),
        makeSnapshot({ operationId: 'op-cancelled', requestId: 'workflow:opt2:cancelled', machineId, state: 'cancelled', revision: 2 }),
      ],
    });
    await expect(cancelledRun.promise).rejects.toMatchObject({ code: 'cancelled' });
    expect(cancelledRun.observations.map(entry => entry.state)).toEqual(['running', 'cancelled']);

    // 3. waiting_for_approval hold -> terminal succeeded
    const approvalRun = await runScenario({
      creationKey: 'workflow:opt2:approval',
      operationId: 'op-approval',
      readSnapshots: [
        makeSnapshot({ operationId: 'op-approval', requestId: 'workflow:opt2:approval', machineId, state: 'running', revision: 1 }),
        makeSnapshot({
          operationId: 'op-approval',
          requestId: 'workflow:opt2:approval',
          machineId,
          state: 'running',
          revision: 2,
          progress: { kind: 'phase', phase: 'waiting_for_approval', label: 'Waiting for approval' },
        }),
        makeSnapshot({
          operationId: 'op-approval',
          requestId: 'workflow:opt2:approval',
          machineId,
          state: 'succeeded',
          revision: 3,
          result: { sessionId: 'session-after-approval' },
        }),
      ],
    });
    await expect(approvalRun.promise).resolves.toEqual({ sessionId: 'session-after-approval' });
    expect(approvalRun.observeCalls).toEqual([
      { waitForTerminal: false, includeSetupReview: false },
      { waitForTerminal: true, includeSetupReview: true },
      { waitForTerminal: true, includeSetupReview: false },
    ]);
    expect(approvalRun.observations.map(entry => entry.progress?.kind === 'phase' ? entry.progress.phase : entry.state))
      .toEqual(['running', 'waiting_for_approval']);

    // 4. setupReview hold -> terminal succeeded
    const setupReviewRun = await runScenario({
      creationKey: 'workflow:opt2:setup-review',
      operationId: 'op-setup-review',
      readSnapshots: [
        makeSnapshot({ operationId: 'op-setup-review', requestId: 'workflow:opt2:setup-review', machineId, state: 'running', revision: 1 }),
        makeSnapshot({
          operationId: 'op-setup-review',
          requestId: 'workflow:opt2:setup-review',
          machineId,
          state: 'running',
          revision: 2,
          domainRef: {
            kind: 'projectCommand',
            purpose: 'setup',
            serverId: 'server-1',
            machineId,
            workspaceRefId: 'workspace',
            cwd: '/repo',
          },
          setupReview: {
            kind: 'pendingApproval',
            code: 'project_setup_consent_required',
            reviewedEffectDigest: 'setup',
            reviewedEffect: { commands: [] },
          },
        }),
        makeSnapshot({
          operationId: 'op-setup-review',
          requestId: 'workflow:opt2:setup-review',
          machineId,
          state: 'succeeded',
          revision: 3,
          result: { sessionId: 'session-after-setup' },
        }),
      ],
    });
    await expect(setupReviewRun.promise).resolves.toEqual({ sessionId: 'session-after-setup' });
    expect(setupReviewRun.observeCalls).toEqual([
      { waitForTerminal: false, includeSetupReview: false },
      { waitForTerminal: true, includeSetupReview: true },
      { waitForTerminal: true, includeSetupReview: false },
    ]);
    expect(setupReviewRun.observations).toHaveLength(2);
    expect(setupReviewRun.observations[1]?.setupReview?.code).toBe('project_setup_consent_required');
  });

  it('starts visibleTeam summary, originSession roles, and action.buildContext concurrently before the first settles', async () => {
    const credentials: persistence.StoredCredentials = { token: makeToken('account-opt-4-parallel'), encryption: null };
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);

    const teamGate = createDeferred<void>();
    const originSessionGate = createDeferred<void>();
    const buildContextGate = createDeferred<void>();
    const started = { team: false, originSession: false, buildContext: false };

    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(input), []) };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
        return {
          status: 200,
          data: {
            status: 'listed',
            rows: [{ key: 'role-overrides', revision: 1, content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } }],
          },
        };
      }
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v2/sessions/lead-session-parallel') {
        started.originSession = true;
        await originSessionGate.promise;
        return {
          status: 200,
          data: {
            session: createSessionRecordFixture({
              id: 'lead-session-parallel',
              encryptionMode: 'plain',
              workDepth: 0,
              metadata: JSON.stringify({
                path: process.cwd(),
                host: 'fixture',
                machineId: 'machine-1',
                flavor: 'claude',
              }),
            }),
          },
        };
      }
      return { status: 404, data: { error: 'unsupported' } };
    });

    vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
      const pathname = new URL(String(url)).pathname;
      if (pathname === '/v1/home/governance/get') {
        return { status: 200, data: HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }) };
      }
      if (pathname === '/v1/teams/get') {
        started.team = true;
        await teamGate.promise;
        return {
          status: 200,
          data: TeamSummaryV1Schema.parse({
            id: 'team-parallel',
            name: 'Team Parallel',
            description: null,
            logo: null,
            archivedAt: null,
            recovery: null,
            policy: {
              v: 1,
              sessionCreationPolicy: 'private_default',
              externalSharingPolicy: 'allowed',
              defaultSessionHistoryAccess: 'from_membership',
              admissionMode: 'invite_only',
              authenticationPolicy: null,
              managedDefaults: null,
              homeDefaults: null,
            },
            managedDefaultsGroupIds: [],
            viewerRole: 'owner',
            capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
            admission: resolveTeamAdmissionProjectionV1(),
            counts: null,
          }),
        };
      }
      return { status: 404, data: { error: 'unsupported' } };
    });

    const capturedStartupInputs: Array<Parameters<NonNullable<Parameters<typeof createProductionFreshWorkflowSessionConversation>[0]['sessionStartup']>>[0]> = [];
    const create = createProductionFreshWorkflowSessionConversation({
      credentials,
      serverId: 'server-1',
      machineId: 'machine-1',
      machineAdmissionTransport: vi.fn(),
      workDepth: 0,
      originRunId: 'run-parallel',
      originSessionId: 'lead-session-parallel',
      visibleTeamId: 'team-parallel',
      action: {
        executor: {} as never,
        observeRun: async () => { throw new Error('No Run is observed in this case'); },
        buildContext: async () => {
          started.buildContext = true;
          await buildContextGate.promise;
          return {
            surface: 'cli',
            authority: 'account_automation',
            defaultSessionId: 'lead-session-parallel',
            approvalProfileId: 'approval-profile-parallel',
          };
        },
      },
      sessionStartup: async input => {
        capturedStartupInputs.push(input);
        return { sessionId: 'session-parallel-1' };
      },
    });

    const pending = create({
      selection: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      },
      workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      creationKey: 'workflow:run-parallel:step-1',
      startupAuthorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' },
    });

    try {
      // Wait for the first pre-spawn read to enter the HTTP boundary, then flush
      // macrotasks so any concurrent siblings also start before teamGate resolves.
      await vi.waitFor(() => {
        expect(started.team).toBe(true);
      });
      await new Promise(resolve => setTimeout(resolve, 25));

      // All three independent pre-spawn reads must be in-flight concurrently
      // while teamGate is still unsettled.
      expect(started).toEqual({
        team: true,
        originSession: true,
        buildContext: true,
      });
    } finally {
      teamGate.resolve();
      originSessionGate.resolve();
      buildContextGate.resolve();
    }

    const created = await pending;
    expect(created).toMatchObject({
      sessionId: 'session-parallel-1',
      machineId: 'machine-1',
    });
    expect(capturedStartupInputs).toHaveLength(1);
    expect(capturedStartupInputs[0]?.request).toMatchObject({
      initialAccess: {
        grants: [{ subject: { kind: 'team', teamId: 'team-parallel' }, accessLevel: 'view', canApprovePermissions: false }],
      },
    });
    expect(capturedStartupInputs[0]?.actionAdmission?.context).toMatchObject({
      approvalProfileId: 'approval-profile-parallel',
      workflowSessionUsesManagedApprovalDefaults: true,
    });
  });
});


describe('remote Workflow Session startup receipts', () => {
  const request = {
    invocationId: 'invocation',
    input: {
      executionTarget: { serverId: 'stable-home', machineId: 'second-computer' },
      directory: { kind: 'path' as const, path: '/work/repo' },
      creationKey: SessionCreationKeyV1Schema.parse('workflow:run:invocation'),
    },
    context: { surface: 'agent' as const, authority: 'account_automation' as const, executionRunWorkflowRunId: 'run' },
  };
  const committed = {
    type: 'success',
    disposition: 'created',
    sessionId: 'new-session',
    executionTarget: { serverId: 'receiver-profile', machineId: 'second-computer' },
    organizationPlacement: { sectionId: null, tagIds: [] },
    initialInput: { status: 'notRequested' },
  };
  const running = makeSnapshot({ operationId: 'start-operation', requestId: request.input.creationKey,
    machineId: 'second-computer', state: 'running' });
  const done = makeSnapshot({ operationId: 'start-operation', requestId: request.input.creationKey,
    machineId: 'second-computer', state: 'succeeded', result: committed });

  it.each(['action', 'session'] as const)('uses the admitted %s operation on the recorded receiver under the portable Home identity', async receipt => {
    const observe = vi.fn<Parameters<typeof createWorkflowRemoteSessionStartup>[0]['observe']>(async (_address, mode) => ({ kind: 'found' as const, operation: mode === 'get' ? running : done }));
    const publish = vi.fn(async () => {});
    const start = createWorkflowRemoteSessionStartup({
      cancel: async () => { throw new Error('startup cancellation was unexpected'); },
      accountId: running.scope.accountId,
      dispatch: async () => ({ ok: true, result: receipt === 'action'
        ? { status: 'accepted', operationId: 'start-operation', machineId: 'second-computer' }
        : { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId: 'new-session',
          operation: { serverId: 'receiver-profile', operationId: 'start-operation', machineId: 'second-computer' } } }),
      observe,
      discover: async () => { throw new Error('an observed result already owns the Session'); },
    });
    await expect(start({ ...request, onObservation: publish })).resolves.toBe('new-session');
    expect(observe).toHaveBeenLastCalledWith({
      key: 'startup', serverId: 'stable-home', machineId: 'second-computer', operationId: 'start-operation',
    }, 'review', undefined);
    expect(publish).toHaveBeenCalledWith(running);
  });

  it.each(['created', 'retained'] as const)('settles a %s Ask through its existing approval artifact', async state => {
    const approval = { kind: 'approval_request_created', artifactId: 'original-ask', actionId: 'session.spawn_new' };
    const receipt = { ...done, result: approval };
    const publish = vi.fn(async () => {});
    const approvalResult = createDeferred<{ ok: true; result: typeof committed }>();
    const observing = createDeferred<void>();
    const observeApproval = vi.fn(async () => { observing.resolve(); return await approvalResult.promise; });
    const start = createWorkflowRemoteSessionStartup({
      cancel: async () => { throw new Error('startup cancellation was unexpected'); },
      accountId: running.scope.accountId,
      dispatch: async () => ({ ok: true, result: { status: 'accepted', operationId: 'start-operation', machineId: 'second-computer' } }),
      observe: async () => state === 'retained' ? { kind: 'not_found' } : { kind: 'found', operation: receipt },
      observeApproval,
      discover: async () => { throw new Error('an Ask still owns the start'); },
    });
    const observed = start({ ...request, onObservation: publish, ...(state === 'retained' ? {
      observationOnly: true, retainedOperationSnapshot: receipt,
      retainedOperation: { key: 'startup', serverId: 'stable-home', machineId: 'second-computer', operationId: 'start-operation' },
    } : {}) });
    const resolution = vi.fn();
    void observed.then(resolution, resolution);
    await Promise.race([observing.promise, observed]);
    expect(resolution).not.toHaveBeenCalled();
    if (state === 'created') expect(publish).toHaveBeenCalledWith(receipt);
    expect(observeApproval).toHaveBeenCalledWith({ artifactId: 'original-ask', machineId: 'second-computer',
      requestId: request.input.creationKey, signal: undefined });
    approvalResult.resolve({ ok: true, result: committed });
    await expect(observed).resolves.toBe('new-session');
  });

  it('uses the Session returned directly by the receiver without discovery', async () => {
    const start = createWorkflowRemoteSessionStartup({
      cancel: async () => { throw new Error('startup cancellation was unexpected'); },
      accountId: running.scope.accountId,
      dispatch: async () => ({ ok: true, result: committed }),
      observe: async () => { throw new Error('there is no operation to observe'); },
      discover: async () => { throw new Error('the receiver already returned the Session'); },
    });
    await expect(start(request)).resolves.toBe(committed.sessionId);
  });

  it.each(['dispatch', 'launch', 'approval'] as const)('preserves a definite receiver refusal at %s', async refusalAt => {
    const refusal = { ok: false as const, errorCode: 'approval_denied', error: 'Request denied' };
    const start = createWorkflowRemoteSessionStartup({
      cancel: async () => { throw new Error('startup cancellation was unexpected'); },
      accountId: running.scope.accountId,
      dispatch: async () => {
        if (refusalAt === 'dispatch') return refusal;
        if (refusalAt === 'launch') return { ok: true, result: { type: 'error', code: 'target_unavailable', retryable: false } };
        return { ok: true, result: { status: 'accepted', operationId: running.operationId, machineId: running.scope.machineId } };
      },
      observe: async () => ({ kind: 'found', operation: { ...done,
        result: { kind: 'approval_request_created', artifactId: 'original-ask', actionId: 'session.spawn_new' } } }),
      observeApproval: async () => refusal,
      discover: async () => { throw new Error('a definite refusal must settle'); },
    });
    await expect(start(request)).rejects.toMatchObject({ code: refusalAt === 'launch' ? 'target_unavailable' : refusal.errorCode });
  });

  it.each(['cancelled', 'failed', 'retained failure'] as const)('settles the remote operation after %s', async end => {
    const failure = { errorCode: 'account_settings_unavailable', error: 'Account settings unavailable' };
    const terminal = makeSnapshot({ operationId: running.operationId, requestId: request.input.creationKey, machineId: running.scope.machineId,
      ...(end === 'cancelled' ? { state: 'cancelled' as const } : { state: 'failed' as const, error: failure }) });
    const address = { key: 'startup', serverId: request.input.executionTarget.serverId,
      machineId: running.scope.machineId, operationId: running.operationId };
    const start = createWorkflowRemoteSessionStartup({
      cancel: async () => { throw new Error('startup cancellation was unexpected'); },
      accountId: running.scope.accountId,
      dispatch: async () => { throw new Error('the retained operation owns the start'); },
      observe: async (_address, mode) => {
        if (end === 'retained failure') return { kind: 'not_found' };
        if (mode === 'get') return { kind: 'found', operation: running };
        if (mode === 'review') return { kind: 'found', operation: { ...running,
          progress: { kind: 'phase', phase: 'waiting_for_approval', label: 'Waiting for approval' } } };
        return { kind: 'found', operation: terminal };
      },
      discover: async () => { throw new Error('the receiver already settled the operation'); },
    });
    await expect(start({ ...request, retainedOperation: address,
      ...(end === 'retained failure' ? { retainedOperationSnapshot: terminal } : {}) }))
      .rejects.toMatchObject({ code: end === 'cancelled' ? end : failure.errorCode });
  });

  it.each(['stop', 'interruption'] as const)('handles %s while observing a retained Group start', async reason => {
    const stop = new AbortController();
    const cancellation = reason === 'stop' ? WORKFLOW_CANCEL_REQUESTED_ABORT_REASON : new WorkflowRuntimeInterruption();
    const address = { key: 'startup', serverId: request.input.executionTarget.serverId,
      machineId: running.scope.machineId, operationId: running.operationId };
    const cancel = vi.fn(async () => {});
    const start = createWorkflowRemoteSessionStartup({
      accountId: running.scope.accountId,
      dispatch: async () => { throw new Error('the retained operation owns the start'); },
      observe: async (_address, mode) => {
        if (mode === 'review') {
          stop.abort(cancellation);
          stop.signal.throwIfAborted();
        }
        return { kind: 'found', operation: running };
      },
      cancel,
      discover: async () => { throw new Error('the receiver already owns the start'); },
    });
    await expect(start({ ...request, poolMachineId: running.scope.machineId,
      context: { ...request.context, signal: stop.signal }, observationOnly: true, retainedOperation: address }))
      .rejects.toBe(cancellation);
    if (reason === 'stop') expect(cancel).toHaveBeenCalledExactlyOnceWith(address);
    else expect(cancel).not.toHaveBeenCalled();
  });

  it('recovers the committed Session after a lost reply using the recorded key', async () => {
    const discover = vi.fn(async () => 'new-session');
    const start = createWorkflowRemoteSessionStartup({
      cancel: async () => { throw new Error('startup cancellation was unexpected'); },
      accountId: running.scope.accountId,
      dispatch: async () => ({ ok: false, errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown' }),
      observe: async () => { throw new Error('there is no receipt to read'); },
      discover,
    });
    await expect(start(request)).resolves.toBe('new-session');
    expect(discover).toHaveBeenCalledWith({ machineId: 'second-computer', runId: 'run',
      creationKey: 'workflow:run:invocation', signal: undefined });
  });

  it('looks up the committed Session when the recorded operation connection is lost', async () => {
    const discover = vi.fn(async () => 'new-session');
    const start = createWorkflowRemoteSessionStartup({
      cancel: async () => { throw new Error('startup cancellation was unexpected'); },
      accountId: running.scope.accountId,
      dispatch: async () => { throw new Error('an observed startup must not be sent again'); },
      observe: async () => { throw new Error('receiver disconnected'); },
      discover,
    });
    await expect(start({ ...request, observationOnly: true, retainedOperation: {
      key: 'startup', serverId: 'stable-home', machineId: 'second-computer', operationId: 'start-operation',
    } })).resolves.toBe('new-session');
    expect(discover).toHaveBeenCalledWith({ machineId: 'second-computer', runId: 'run',
      creationKey: 'workflow:run:invocation', signal: undefined });
  });

  it('reports an unavailable Home when it cannot find the Session after an uncertain dispatch', async () => {
    const start = createWorkflowRemoteSessionStartup({
      cancel: async () => { throw new Error('startup cancellation was unexpected'); },
      accountId: running.scope.accountId,
      dispatch: async () => ({ ok: false, errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown' }),
      observe: async () => { throw new Error('there is no receipt to read'); },
      discover: async () => { throw new Error('Home temporarily unavailable'); },
    });
    await expect(start(request)).rejects.toMatchObject({ code: 'workflow_startup_discovery_unavailable' });
  });

  it('rejects an operation published for another creation key', async () => {
    const start = createWorkflowRemoteSessionStartup({
      cancel: async () => { throw new Error('startup cancellation was unexpected'); },
      accountId: running.scope.accountId,
      dispatch: async () => ({ ok: true, result: { status: 'accepted', operationId: 'start-operation', machineId: 'second-computer' } }),
      observe: async () => ({ kind: 'found', operation: { ...running, requestId: 'workflow:other:invocation' } }),
      discover: async () => 'new-session',
    });
    await expect(start(request)).rejects.toMatchObject({ code: 'workspace_conflict' });
  });
});
