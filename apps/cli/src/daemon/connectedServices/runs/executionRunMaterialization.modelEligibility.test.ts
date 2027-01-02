import '@/testkit/http/vendorNetworkGuard';
import { randomUUID } from 'node:crypto';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer as createNetServer, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import fastify from 'fastify';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  accountSettingsParse,
  createActionExecutor,
  buildConnectedServiceCredentialRecord,
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
  QualifiedConnectedAccountGroupV4Schema,
  QualifiedConnectedAccountServiceRefSchema,
  QualifiedConnectedAccountGroupActiveAccountV4Schema,
  QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema,
  QualifiedConnectedAccountListResponseV4Schema,
  sealQualifiedConnectedAccountContentEnvelope,
  openQualifiedConnectedAccountContentEnvelope,
  ConnectedServiceCredentialRecordV1Schema,
  ConnectedServiceBindingsV2Schema,
  type QualifiedConnectedAccountCredentialMetadataV4,
  QualifiedConnectedAccountRefSchema,
  sameQualifiedConnectedAccountRef,
} from '@happier-dev/protocol';
import type {
  AgentConversationOpener,
  AgentExecutionRunOpenRequest,
  AgentRuntime,
  AgentSessionOpenRequest,
  AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isOwnedQualifiedConnectedAccountGroupMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createCodexAppServerTurnFailure } from '@happier-dev/plugins-codex/agent/runtime/appServer/turns/failure';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { resolveExecutionRunInitialInputLocalId } from '@/agent/runtime/bridges/executionRun/initialInput';
import type { ApiClient } from '@/api/api';
import type { ExecutionRunAdmittedPendingInputV1, ExecutionRunPendingInputBinding } from '@/api/session/client/transport/sessionClientInteractionApi';
import { logger } from '@/ui/logger';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import {
  parseQualifiedConnectedAccountCredentialPlaintextV1,
  projectQualifiedConnectedAccountCredentialPlaintextV1,
} from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import {
  QualifiedConnectedAccountCredentialMutationV4Schema,
  QualifiedConnectedAccountRefreshLeaseV4Schema,
} from '@happier-dev/protocol';
import { ConnectedServiceRefreshCoordinator } from '../refresh/ConnectedServiceRefreshCoordinator';
import { ConnectedServiceQuotasCoordinator } from '../quotas/ConnectedServiceQuotasCoordinator';
import { createProviderAccountUsageStore } from '../accountUsage/store';
import { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import {
  resolveQualifiedPurposeBindingSnapshotForAgentSpawn,
  resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn,
} from '../requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { createLazyExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/hostRuntime/lazy';
import {
  createNativeAgentExecutionRunContextLeaseFactory,
  createNativeAgentExecutionRunHostRuntime,
} from '@/agent/runtime/bridges/executionRun/nativeAgentExecutionRun';
import {
  resolveBackendEngineAdapterResolution,
  resolveCliEngineRegistry,
} from '@/agent/runtime/registry/engineRegistry';
import { resolveEngineAdapterResolutionFromRegistry } from '@/agent/runtime/registry/engineRegistry/resolution';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import type { NativeAgentSessionInteractionHostBinding } from '@/agent/runtime/registry/engineRegistryTypes';
import { createExecutionRunRuntime } from '@/agent/runtime/bridges/executionRun/runtime/create';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { RUNNER_REPLACEMENT_RUN_LIST_REQUEST } from '@/agent/runtime/bridges/executionRun/executionRunBridgeContract';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { reloadConfiguration } from '@/configuration';
import { bindRequesterSessionCredentialScope, writeDaemonState } from '@/persistence';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { ExecutionRunRejectedStartError } from '@/agent/runtime/bridges/executionRun/errors';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import {
  createUnavailablePluginServices,
  PLUGIN_SERVICE_UNAVAILABLE_CODE,
} from '@/plugins/runtime/invocation/services/unavailable';
import { createPurposeTargetResolver } from '@happier-dev/cli-common/connectedAccounts';
import { createConnectedAccountPurposeBindingOwner, readPurposePoolSelectionMismatch } from '../purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createOwnMachineBrokerCredentialOpener } from '../brokerMachineCredential';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import { applyConnectedAccountRequestAuthRecovery, type ConnectedAccountRequestAuthRecoveryInput } from '../requestAuth/ConnectedAccountRequestAuthRecovery';
import { createConnectedAccountRequestAuthSubjectRegistry } from '../requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { readConnectedServiceChildSelectionsFromEnv } from '../connectedServiceChildEnvironment';
import {
  HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
  serializeConnectedServiceChildSelectionValues,
} from '../connectedServiceChildEnvironment';
import {
  getConnectedServiceRuntimeAuthAdapter,
  classifyConnectedServiceRuntimeFailureForTarget,
} from '../catalogHooks';
import { resolveConnectedServiceAuthForSpawn } from '../resolveConnectedServiceAuthForSpawn';
import { resolveConnectedServiceAuthForLaunch } from '../resolveConnectedServiceAuthForLaunch';
import { resolveConnectedServiceMaterializedRootDir } from '../materialize/resolveConnectedServiceMaterializedRootDir';
import { createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator } from '../runtimeAuth/createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator';
import { createExecutionRunConnectedServicesBridge } from './executionRunMaterialization';
import { readExecutionRunConnectedServiceGenerationCurrent } from './executionRunGenerationAdmission';
import { CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES, EXECUTION_RUN_ACCOUNTS_CHANGED,
  type ConnectedServiceRunMaterializationHandlerResult } from './materializeContract';
import type { ConnectedServiceDaemonAuthBridgeRegistration } from '../daemonAuthBridgeTypes';
import { createSessionConnectedServiceRuntimeAuthRefreshHandler } from '../sessionRuntimeAuthRefresh';
import { ConnectedServiceRuntimeAuthRefreshSelectionSchema } from '../runtimeAuthRefreshAuthorization';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { createCliConnectedServiceAction } from '@/session/actions/connectedServiceActionDeps';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import {
  checkExecutionRunConnectedServicesGenerationCurrent,
  requestExecutionRunConnectedServicesMaterialization,
  requestExecutionRunConnectedServiceRuntimeAuthRefresh,
} from '@/daemon/controlClient';
import { deriveConnectedServiceRunMaterializeToken } from './capabilityToken';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import * as runtimeRecovery from '../runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { selectHostRequesterExecutionIdentity, type HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from '../runtimeAuth/temporaryThrottleRetryScheduler';
import { createRecoveryIntentFileStore } from '../recoveryScheduler/recoveryIntentFileStore';
import { connectedServiceRecoveryScopeKey } from '../runtimeRegistry/target';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import { createStablePluginExecService, readPluginExecProcessCustodyForHost, type HostAgentNativeLaunchPreparation } from '@/plugins/runtime/invocation/services/exec';
import { prepareProjectAgentLaunch } from '@/workspaces/projectSetup/projectAgentLaunch';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { connectedAccountProjectionFamily } from '@/plugins/projection/registry/connectedAccounts';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';

const codexProcessCleanups = new Set<() => Promise<void>>();
const requesterAttribution = {
  serverId: 'fixture-home',
  accountId: 'fixture-owner',
  machineId: 'fixture-machine',
  installationId: 'fixture-installation',
} satisfies RequesterWorkAttributionV1;
const fixtureAgentIsolation = {
  requesterIdentity: selectHostRequesterExecutionIdentity({
    hostHomeServerIdentityId: requesterAttribution.serverId,
    hostAccountAgent: { ...requesterAttribution, custodianAccountId: requesterAttribution.accountId },
  }),
  read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
} satisfies HostAgentIsolationLaunchContext;

const service = {
  pluginId: 'happier.agent.codex',
  localId: 'openai-codex',
} as const;
const serviceId = 'happier.agent.codex/openai-codex';
const modelId = 'gpt-6.1-sol';
const memberIds = ['first', 'second', 'third'];
const leadSessionId = 'claude-lead-session';
const revision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
const runId = 'composed-model-run';
const codexProcessThreadId = '019fea40-8040-7d00-9b7e-9b8f3b5cfca7';
const runnerPid = 4242;
type Materialization = Extract<
  ConnectedServiceRunMaterializationHandlerResult,
  { ok: true }
>;

function createParentSessionInteractionHost(sessionId: string, directory: string): NativeAgentSessionInteractionHostBinding {
  const machineId = requesterAttribution.machineId;
  return {
    session: {
      sessionId,
      getMetadataSnapshot: () => createTestMetadata({ path: directory, machineId }),
      updateMetadata: vi.fn(),
      updateAgentState: vi.fn(),
      enqueueAgentMessageCommitted: vi.fn(),
    },
    machineId,
    permissionHandler: createExecutionRunPermissionHandler({ permissionMode: 'read_only', backendId: 'codex' }),
  };
}

async function createCodexProcessBoundary(
  prepareAgentNativeLaunch: HostAgentNativeLaunchPreparation,
  rejectStart: boolean,
  onRequest?: (method: string) => void,
  beforeReply?: (method: string) => Promise<void>,
) {
  const rpcRequests: Array<{ method: string; params: unknown }> = [];
  const controller = new AbortController();
  let socket: Socket | undefined;
  let activeAccountId: string | null = null;
  let turnNumber = 0;
  let activeTurnId = 'provider-turn';
  const answer = (method: string, params: unknown): JsonValue => {
    rpcRequests.push({ method, params });
    onRequest?.(method);
    if (method === 'thread/resume' || method === 'thread/read') return { thread: { id: codexProcessThreadId } };
    if (method === 'thread/start') {
      if (rejectStart) throw new Error(`model '${modelId}' is not enabled in rustponsesapi`);
      return { threadId: codexProcessThreadId };
    }
    if (method === 'turn/start') {
      turnNumber += 1;
      activeTurnId = turnNumber === 1 ? 'provider-turn' : `provider-turn-${turnNumber}`;
      return { turnId: activeTurnId };
    }
    if (['model/list', 'collaborationMode/list', 'experimentalFeature/list'].includes(method)) return { data: [] };
    if (method === 'account/login/start') {
      if (!params || typeof params !== 'object' || Array.isArray(params)
        || !('type' in params) || params.type !== 'chatgptAuthTokens'
        || !('accessToken' in params) || typeof params.accessToken !== 'string'
        || !('chatgptAccountId' in params) || typeof params.chatgptAccountId !== 'string') {
        throw new Error('Unexpected fixture login request');
      }
      activeAccountId = params.chatgptAccountId;
      return { type: 'chatgptAuthTokens' };
    }
    if (method === 'account/read') return { account: activeAccountId ? { id: activeAccountId } : null };
    if (method === 'account/rateLimits/read') return { rateLimits: {} };
    return {};
  };
  const write = (message: unknown) => {
    if (!socket || socket.destroyed) throw new Error('Fixture Codex process is not running');
    socket.write(JSON.stringify(message) + '\n');
  };
  const server = createNetServer((connection) => {
    socket = connection;
    createInterface({ input: connection }).on('line', async (line) => {
      const request: unknown = JSON.parse(line);
      if (!request || typeof request !== 'object' || !('id' in request)
        || !('method' in request) || typeof request.method !== 'string') return;
      try {
        const result = answer(request.method, 'params' in request ? request.params : undefined);
        if (beforeReply) await beforeReply(request.method);
        if (!connection.destroyed) write({ id: request.id, result });
      } catch (error) {
        if (!connection.destroyed) {
          write({ id: request.id, error: { code: -32000, message: error instanceof Error ? error.message : 'Fixture request failed' } });
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture Codex listener unavailable');
  // A real executable also works when the native Session holder starts it in
  // another process. Only the external Codex protocol peer is substituted.
  const executableArgs = ['-e', `
    if (!process.argv.includes('app-server') || process.argv.includes('--help')) {
      process.stdout.write('realtime_conversation under development false\\n');
    } else {
      const socket = require('node:net').connect(${address.port}, '127.0.0.1');
      process.stdin.pipe(socket);
      socket.pipe(process.stdout);
      socket.on('close', () => process.exit(0));
      socket.on('error', () => process.exit(1));
    }
  `, '--'];
  const exec = createStablePluginExecService({
    signal: controller.signal,
    isOccurrenceCurrent: () => true,
    agentIsolation: fixtureAgentIsolation,
    resolveExecutable: async () => ({ command: process.execPath, args: executableArgs }),
    resolvePath: async () => process.cwd(),
    prepareAgentNativeLaunch,
    systemTools: {
      resolve: async () => ({
        grantId: 'fixture-codex',
        toolId: 'codex-cli',
        displayName: 'Fixture Codex',
        source: 'system',
        executablePath: process.execPath,
        launch: { kind: 'binary', executablePath: process.execPath, args: executableArgs, env: {} },
      }),
    },
  });
  codexProcessCleanups.add(async () => {
    controller.abort();
    const custody = readPluginExecProcessCustodyForHost(exec);
    try {
      await custody.requestStop();
      await custody.waitForSettlement();
    } finally {
      socket?.destroy();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
  return {
    rpcRequests,
    exec,
    exhaustAccount() {
      write({ method: 'turn/completed', params: {
        threadId: codexProcessThreadId, turn: { id: activeTurnId, status: 'failed', error: {
          codexErrorInfo: 'usageLimitExceeded', message: "You've hit your usage limit. Try again at 5:00 PM.",
        } },
      } });
    },
    answer(text: string) {
      write({ method: 'item/agentMessage/delta', params: {
        threadId: codexProcessThreadId, turnId: activeTurnId, itemId: `answer-${activeTurnId}`, delta: text,
      } });
      write({ method: 'turn/completed', params: {
        threadId: codexProcessThreadId, turn: { id: activeTurnId, status: 'completed' },
      } });
    },
    async finish(acceptedFailure: boolean) {
      if (acceptedFailure) write({ method: 'item/agentMessage/delta', params: {
        threadId: codexProcessThreadId, turnId: activeTurnId, itemId: `answer-${activeTurnId}`, delta: 'accepted work',
      } });
      write({ method: 'turn/completed', params: {
        threadId: codexProcessThreadId, turn: {
          id: activeTurnId, status: acceptedFailure ? 'failed' : 'completed',
          ...(acceptedFailure ? { error: { message: `model '${modelId}' is not enabled in rustponsesapi` } } : {}),
        },
      } });
    },
  };
}

async function createScenario() {
  const root = await mkdtemp(join(tmpdir(), 'happier-run-model-proof-'));
  const baseDir = join(root, 'materialized');
  const credentials = { token: 'test-server-token', encryption: null };
  const nativeHome = fastify();
  const nativeHomeOrigin = 'http://composed-run-native-home.test';
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const accountSettings = accountSettingsParse({
    providerDefaultModelSelectionsByAgentTargetKeyV1: {
      [agentTargetKey]: { v: 1, updatedAt: 1, ref: { agentTargetKey, providerConnectionId: null, modelId } },
    },
  });
  const promptCredentials = bindRequesterSessionCredentialScope({
    token: `header.${Buffer.from(JSON.stringify({ sub: requesterAttribution.accountId })).toString('base64url')}.signature`,
    encryption: null,
  }, {
    serverId: requesterAttribution.serverId,
    serverHttpBaseUrl: nativeHomeOrigin,
    requesterSession: {
      sessionId: leadSessionId,
      attribution: requesterAttribution,
      machineAdmission: { custodianAccountId: requesterAttribution.accountId, role: 'use' },
    },
  });
  let savedSignIn: 'pool' | 'third' | null = null;
  let runnerParentSessionId: string | null = null;
  const subscription = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({
    agentId: 'codex', contributions: getResolvedContributionRegistry(),
  })?.authorizedPurposes.find(purpose => purpose.serviceRefs.some(ref => ref.localId === service.localId));
  if (!subscription) throw new Error('Missing Codex subscription purpose');
  nativeHome.get('/v1/account/encryption', async () =>
    AccountEncryptionModeResponseSchema.parse({ mode: 'plain', updatedAt: 1 }),
  );
  nativeHome.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ settingsVersion: 1 }));
  nativeHome.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: accountSettings }, version: 1 }));
  nativeHome.get(`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, async () => ({
    status: 'present', revision: savedSignIn === 'third' ? 2 : 1,
    content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: savedSignIn ? [{
      purpose: subscription.purpose,
      target: savedSignIn === 'pool'
        ? { kind: 'group', service, groupId: 'pool' }
        : { kind: 'account', account: { service, accountId: savedSignIn } },
    }] : [] } } },
  }));
  nativeHome.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, async () =>
    ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', rows: [], coverage: 'complete' }),
  );

  nativeHome.post('/v4/connect/qualified/group/active-account', async (request, reply) => {
    const mutation = QualifiedConnectedAccountGroupActiveAccountV4Schema.parse(request.body);
    if (!('connectedAccountId' in mutation) || mutation.expectedIncarnation !== currentGroup.incarnation
      || mutation.expectedGeneration !== currentGroup.generation) return reply.code(409).send();
    currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
      ...currentGroup,
      activeConnectedAccountId: mutation.connectedAccountId,
      generation: currentGroup.generation + 1,
      state: { ...currentGroup.state, lastSwitchReason: 'manual' },
    });
    return { group: currentGroup };
  });
  await nativeHome.ready();
  const restoreNativeHome = installAxiosFastifyAdapter({ app: nativeHome, origin: nativeHomeOrigin });
  const prepareAgentNativeLaunch: HostAgentNativeLaunchPreparation = async (signal, cwd, environment) => {
    // This Home has no Project association; the real launch owner must establish
    // that fact rather than the process fixture granting native readiness.
    const prepared = await prepareProjectAgentLaunch({
      cwd: cwd ?? root,
      machineId: 'fixture-machine',
      serverId: 'fixture-home',
      serverHttpBaseUrl: nativeHomeOrigin,
      account: {
        credentials,
        sessionCustody: {
          serverId: 'fixture-home',
          accountId: 'fixture-owner',
          serverHttpBaseUrl: nativeHomeOrigin,
          isCurrent: async () => !signal.aborted,
        },
      },
      signal,
      ...(environment ? { configEnvironment: environment } : {}),
    });
    expect(prepared).toEqual({ kind: 'notAssociated' });
    return undefined;
  };
  let nowMs = 1_000;
  let recoveryResumePromptMode: 'off' | 'standard' | 'custom' = 'standard';
  let recoveryCustomResumePrompt: string | null = null;
  let reportArmed: (() => void) | null = null;
  const recoveryScheduler = new ConnectedServiceTemporaryThrottleRetryScheduler(
    {
      nowMs: () => nowMs,
      jitterMs: () => 0,
      store: createRecoveryIntentFileStore(join(root, 'recovery.json')),
      onStateChange: (_key, intent) => {
        if (intent?.scope?.kind === 'run' && intent.status === 'waiting')
          reportArmed?.();
      },
      resume: async () => {
        throw new Error('Run recovery must not resume a Session');
      },
    },
  );
  let currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
    v: 1,
    ref: { service, groupId: 'pool' },
    incarnation: 'pool-row',
    displayName: 'Pool',
    policy: {
      autoSwitch: true,
    },
    activeConnectedAccountId: memberIds[0],
    generation: 7,
    runtimeStateRevision: 0,
    state: {},
    createdAt: 1,
    updatedAt: 1,
    members: memberIds.map((connectedAccountId, priority) => ({
      v: 1,
      connectedAccountId,
      priority,
      enabled: true,
      state: {},
      createdAt: 1,
      updatedAt: 1,
    })),
  });
  const initialGroup = currentGroup;
  const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({
    service,
    accounts: memberIds.map((accountId) => ({
      ref: { service, accountId },
      status: 'connected',
      authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned',
      credentialRevision: revision,
      configurationReady: true,
      configurationRevision: null,
      scopes: [],
    })),
  });
  const records = new Map(
    memberIds.map((profileId) => [
      profileId,
      buildConnectedServiceCredentialRecord({
        now: 1,
        serviceId: 'openai-codex',
        profileId,
        kind: 'oauth',
        expiresAt: null,
        oauth: {
          accessToken: `test-access-${profileId}`,
          refreshToken: `test-refresh-${profileId}`,
          idToken: null,
          scope: null,
          tokenType: null,
          providerAccountId: `test-account-${profileId}`,
          providerEmail: null,
        },
      }),
    ]),
  );
  const initialRecords = new Map(records);
  const credentialReads: QualifiedConnectedAccountRef[] = [];
  let credentialGate: Readonly<{
    entered(signal?: AbortSignal): Promise<void>;
  }> | null = null;
  const credentialRevisions = new Map(
    memberIds.map((profileId) => [profileId, revision]),
  );
  const credentialMetadata = new Map<
    string,
    QualifiedConnectedAccountCredentialMetadataV4
  >(memberIds.map((profileId) => [profileId, { scopes: [] }]));
  const runtimeTargetRegistry = new ConnectedServiceRuntimeRegistry();
  // The API responses are the external Home/credential transport boundary. Selection,
  // envelope opening, purpose admission, plugin materialization and pool state stay real.
  const api = {
    getAccountEncryptionMode: async () => 'plain',
    getConnectedServiceCredentialPlain: async (input: {
      profileId: string;
    }) => {
      return {
        revisionSemantics: 'revisioned',
        credentialRevision: credentialRevisions.get(input.profileId),
        content: { t: 'plain', v: records.get(input.profileId) },
      };
    },
  } as unknown as ApiClient;
  const readCredential = async ({
    ref,
    signal,
  }: {
    ref: QualifiedConnectedAccountRef;
    signal?: AbortSignal;
  }) => {
    credentialReads.push(QualifiedConnectedAccountRefSchema.parse(ref));
    await credentialGate?.entered(signal);
    return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref,
      authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned',
      credentialRevision: credentialRevisions.get(ref.accountId),
      configurationRevision: null,
      content: credentialMetadata.get(ref.accountId)?.secretLocation === 'broker'
        ? { t: 'plain', v: { pointer: 'broker-test' } }
        : sealQualifiedConnectedAccountContentEnvelope({
            kind: 'credential',
            accountMode: 'plain',
            payload: records.get(ref.accountId),
            randomBytes: (length) => new Uint8Array(length),
          }),
      metadata: credentialMetadata.get(ref.accountId),
    });
  };
  const installedBrokerOrigin = vi.fn(() => 'http://127.0.0.1:0');
  const openInstalledBroker = createOwnMachineBrokerCredentialOpener({
    credentials: {
      ...credentials,
      token: `header.${Buffer.from(JSON.stringify({ sub: requesterAttribution.accountId })).toString('base64url')}.signature`,
    },
    readServerHttpBaseUrl: installedBrokerOrigin,
  });
  let checkOwnBroker = false;
  const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({
    openBrokerCredential: async (request) => {
      if (checkOwnBroker) return await openInstalledBroker(request);
      expect(request.snapshot.ref.accountId).toBe('first');
      return { v: 1, values: { accessToken: 'broker-run-access', providerAccountId: 'broker-run-account',
        expiresAtMs: '1940000000000' } };
    },
    reloadController: pluginReloadController,
    credentials,
    getAccountEncryptionMode: async () => 'plain',
    readCredential,
    configuration: {
      read: async () => null,
      secrets: {
        admit: async () => undefined,
        has: async () => false,
        read: async () => null,
      },
    },
  });
  let readCommittedPurposeSelection = false;
  const resolveCommittedPurpose = createPurposeTargetResolver({
    available: true,
    async resolveService(ref) {
      if (ref.pluginId !== service.pluginId || ref.localId !== service.localId) return null;
      const registry = getResolvedContributionRegistry();
      const entry = connectedAccountProjectionFamily.project({ generation: 0, registry }).entriesById[serviceId];
      if (!entry || entry.pluginId !== ref.pluginId) return null;
      return { service, authentication: entry.authentication };
    },
    listAccounts: async () => accounts.accounts,
    readGroup: async ({ groupId }) => groupId === currentGroup.ref.groupId ? currentGroup : null,
  });
  const createPurposeOwner = () => createConnectedAccountPurposeBindingOwner({
    store: {
      read: async () => ({ v: 1, bindings: [] }),
      update: async (mutate) => mutate({ v: 1, bindings: [] }),
      subscribe: () => ({ dispose() {} }),
    },
    selectTarget: async () => {
      throw new Error('No interactive selection in a finite Run');
    },
    resolveTarget: async (target, signal, observationOnly, accountInUse, pickPoolAccount) => readCommittedPurposeSelection
      ? resolveCommittedPurpose(target, signal, observationOnly, accountInUse, pickPoolAccount) : ({
      displayName: 'Fixture account',
      account:
        target.kind === 'account'
          ? target.account
          : { service, accountId: currentGroup.activeConnectedAccountId! },
      ...(target.kind === 'group'
        ? { group: { groupId: 'pool', generation: currentGroup.generation } }
        : {}),
    }),
    materializeAccount: async ({
      account,
      request,
      credentialRevisionBasis,
      delivery,
      signal,
    }) => {
      const receipt = await established.invokeWithReceipt({
        account,
        operation: { kind: 'materialize', request },
        delivery,
        signal,
      });
      credentialRevisionBasis?.captureCredentialRevision(
        receipt.basis.credentialRevision,
      );
      return receipt.result;
    },
    resolveCredentialRevision: async (account, signal) =>
      established.readCredentialRevision({ account, signal }),
    projectTargetAccounts: async () => {
      throw new Error('No account listing in this recipe');
    },
    assertTargetAccountMaterializable: async () => {
      throw new Error('No listed account materialization in this recipe');
    },
  });
  const purposeOwner = createPurposeOwner();
  let providerExchanges = 0;
  let providerGate: Promise<void> | null = null;
  let providerEntered: (() => void) | null = null;
  const { fetch: fetchLoopback } =
    await vi.importActual<typeof import('undici')>('undici/index.js');
  // Only the external provider transport is substituted; the production HTTP
  // policy, Connected Account runtime, refresh CAS and native-home writes stay real.
  const providerFetch = async (
    ...[input, options]: Parameters<typeof fetch>
  ) => {
    const url = input instanceof Request ? input.url : String(input);
    const parsedUrl = new URL(url);
    // Daemon control stays on real loopback HTTP beneath the composed client.
    if (parsedUrl.protocol === 'http:' && parsedUrl.hostname === '127.0.0.1')
      return fetchLoopback(url, options as Parameters<typeof fetchLoopback>[1]);
    if (url !== 'https://auth.openai.com/oauth/token')
      throw new Error('Unexpected provider transport');
    providerExchanges += 1;
    providerEntered?.();
    await providerGate;
    return new Response(
      JSON.stringify({
        access_token: `refreshed-access-${providerExchanges}`,
        refresh_token: `refreshed-refresh-${providerExchanges}`,
        id_token: 'fixture-id-token',
        expires_in: 3600,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };
  const runtimeLease = await pluginReloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: () =>
      resolveExecutablePluginRuntimeRegistry({
        happyHomeDir: root,
        pluginIds: ['happier.agent.codex'],
        agentIsolation: fixtureAgentIsolation,
        connectedAccounts: purposeOwner,
        scopedActionRuntime: {
          credentials,
          actionsSettingsProvider: createActionSettingsProvider(),
        },
        qualifiedConnectedAccountEstablishedRuntimeOwner: established,
        resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({
          kind: 'development',
          registeredRootId: `composed-run-fixture:${pluginId}`,
          canonicalRoot: rootPath,
          observedRevision: 1,
        }),
      }),
  });
  const commits: string[] = [];
  // Resolve the runtime before another Connected Account consumer warms its
  // catalog, as detached admission does on a cold daemon.
  const engine = await resolveBackendEngineAdapterResolution('codex');
  if (!engine) throw new Error('Admitted Codex engine unavailable');
  const authAdapter = await getConnectedServiceRuntimeAuthAdapter('codex');
  if (!authAdapter) throw new Error('Admitted Codex classifier unavailable');
  let quotaProbeUnavailable = false;
  let invalidRecoveryGroup = false;
  const accountUsageStore = createProviderAccountUsageStore();
  // A real unconfigured quota runtime reports incomplete evidence, not exhaustion.
  const quotas = new ConnectedServiceQuotasCoordinator({
    api,
    credentials,
    accountUsageStore,
    now: () => nowMs,
    randomBytes: (length) => new Uint8Array(length),
  });
  const coordinatorOptions: Parameters<
    typeof createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator
  >[0] = {
    token: credentials.token,
    nowMs: () => nowMs,
    api: {
      readGroup: async () => {
        if (invalidRecoveryGroup) QualifiedConnectedAccountServiceRefSchema.parse("invalid-service");
        return currentGroup;
      },
      listAccounts: async () => accounts,
      setActiveAccount: async (input) => {
        const mutation =
          QualifiedConnectedAccountGroupActiveAccountV4Schema.parse(
            input.mutation,
          );
        if (!('connectedAccountId' in mutation)) throw new Error('Expected an owned member');
        commits.push(mutation.connectedAccountId);
        currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
          ...currentGroup,
          activeConnectedAccountId: mutation.connectedAccountId,
          generation: currentGroup.generation + 1,
        });
        return currentGroup;
      },
      updateRuntimeState: async (input) => {
        const patch =
          QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema.parse(
            input.patch,
          );
        currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
          ...currentGroup,
          runtimeStateRevision: currentGroup.runtimeStateRevision + 1,
          members: currentGroup.members.map((member) => ({
            ...member,
            state:
              patch.runtimeState.memberStates.find(
                (state) =>
                  'connectedAccountId' in state && isOwnedQualifiedConnectedAccountGroupMemberV4(member)
                  && state.connectedAccountId === member.connectedAccountId,
              )?.state ?? member.state,
          })),
        });
        return currentGroup;
      },
    },
    applyGeneration: async () => ({ ok: true, mode: 'spawn_next_turn' }),
  };
  const coordinator =
    createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator(
      coordinatorOptions,
    );
  let parentApplications = 0;
  const parentCoordinator =
    createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
      ...coordinatorOptions,
      applyGeneration: async () => {
        parentApplications += 1;
        return { ok: false, errorCode: 'restart_failed' };
      },
    });
  const runnerIdentity = {};
  let runnerCurrent = true;
  let nativeRefreshCoordinator: ConnectedServiceRefreshCoordinator | null =
    null;
  const resolveDaemonAuthBridge =
    async (): Promise<ConnectedServiceDaemonAuthBridgeRegistration> => ({
      serviceId,
      refresh: async (request, context) => {
        if (
          !nativeRefreshCoordinator ||
          !context ||
          !request.expectedCredentialRevision ||
          !request.refreshAttemptId
        ) {
          return {
            status: 'unavailable',
            reason: 'fixture_refresh_unavailable',
          };
        }
        const selection = context.target.connectedServiceSelections.find(
          (candidate) => candidate.serviceId === serviceId,
        );
        if (!selection)
          return {
            status: 'unavailable',
            reason: 'fixture_selection_unavailable',
          };
        return nativeRefreshCoordinator.refreshConnectedServiceCredentialForRuntimeAuthBridge(
          {
            target: context.target,
            isCurrent: context.isCurrent,
            serviceId,
            acceptSettledCredentialRevision:
              context.acceptSettledCredentialRevision,
            profileId:
              selection.kind === 'profile'
                ? selection.profileId
                : selection.activeProfileId,
            expectedCredentialRevision: request.expectedCredentialRevision,
            refreshAttemptId: request.refreshAttemptId,
            authority: request.runId ? context.authority : runnerIdentity,
          },
        );
      },
    });
  let requestAuth: Awaited<ReturnType<typeof purposeOwner.activatePurposeBindings>>['requestAuth'] | undefined;
  const createBridge = (targets: ConnectedServiceRuntimeRegistry, purposes: typeof purposeOwner) => createExecutionRunConnectedServicesBridge({
    recordRuntimeTurnCompleted: async ({ runId }) => {
      const lifecycle = {
        sessionId: connectedServiceRecoveryScopeKey({ kind: 'run', runId }),
        event: 'assistant_message_end' as const,
        terminalStatus: 'completed' as const,
      };
      await recoveryScheduler.recordTurnLifecycle({
        ...lifecycle,
        observedAtMs: nowMs,
      });
    },
    classifyRuntimeFailure: classifyConnectedServiceRuntimeFailureForTarget,
    recoverRuntimeFailure: (input) => {
      return runtimeRecovery.recoverConnectedServiceRuntimeFailure({
        scope: { kind: 'run', runId: input.runId },
        selection: input.selection,
        classification: input.classification,
        refreshCredential: input.refreshCredential,
        isCurrent: input.isCurrent,
        signal: input.signal,
        temporaryThrottleScheduler: recoveryScheduler,
        nowMs: () => nowMs,
        continuation: {
          interruptedOriginId: input.interruptedOriginId,
          resumePromptMode: recoveryResumePromptMode,
          customResumePrompt: recoveryCustomResumePrompt,
          recoveryKind: input.classification.kind,
        },
        quotaWake: {
          store: accountUsageStore,
          readGroup: async ({ groupId }) => groupId === currentGroup.ref.groupId ? currentGroup : null,
          isCurrent: input.isCurrent,
        },
        switchCoordinator: {
          observeCurrentGenerationForRecovery: (observation) =>
            coordinator.observeCurrentGenerationForRecovery({ ...observation, serviceId: service }),
          switchAfterClassifiedFailure: async (failure) => {
            const result = await coordinator.switchAfterClassifiedFailure({
              ...failure,
              serviceId: service,
            });
            return result;
          },
        },
      });
    },
    resolveAuthForSpawn: (input) =>
      resolveConnectedServiceAuthForLaunch(
        {
          ...input,
          activateQualifiedPurposeBindings: snapshot => input.activateQualifiedPurposeBindings(snapshot),
          activeServerDir: join(root, 'server'),
          baseDir,
          credentials,
          api,
          ...(quotaProbeUnavailable ? { accountUsageStore } : {}),
          nowMs: () => nowMs,
          processEnv: {
            NODE_ENV: 'test',
            HOME: root,
            CODEX_HOME: join(root, 'native-source'),
          },
          qualifiedConnectedAccountApi: {
            readGroup: async () => currentGroup,
            listAccounts: async () => accounts,
          },
          authGroupSwitchCoordinator: {
            switchBeforeTurn: (request) =>
              parentCoordinator.switchBeforeTurn({
                ...request,
                serviceId: service,
              }),
          },
        },
        async (selection) =>
          createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
            ...coordinatorOptions,
            applyGeneration: selection.applyGeneration,
            ...(quotaProbeUnavailable
              ? {
                  accountUsageStore,
                  probeQuotaSnapshotsForGroup: (input) =>
                    quotas.probeGroupQuotaSnapshots({
                      ...input,
                      serviceId,
                    }),
                }
              : {}),
          }),
      ),
    recoverRejectedStart: ({ selection, modelId: requestedModel, isCurrent }) =>
      coordinator.switchAfterClassifiedFailure({
        serviceId: service,
        groupId: selection.groupId,
        observedProfileId: selection.activeProfileId,
        reason: 'plan',
        limitCategory: 'plan_invalid',
        quotaScope: 'model',
        providerLimitId: requestedModel,
        rejectedStart: true,
        expectedFailureSource: {
          profileId: selection.activeProfileId,
          groupGeneration: selection.generation,
          credentialRevision: selection.credentialRevision!,
          isCurrent,
        },
      }),
    registerRunTargets: (input) => {
      targets.registerRunTarget({
        ...input,
        pid: input.runnerPid,
      });
    },
    unregisterRunTargets: (runKey) => {
      targets.unregisterRunKey(runKey);
    },
    finishRunRecovery: async (runKey) => {
      await recoveryScheduler.finishRun(runKey);
    },
    getRunRuntimeTarget: (runKey) =>
      targets.getRunTargetByRunKey(runKey),
    isRunRecoveryTargetCurrent: (runKey, target, serviceId) =>
      targets.isRunRecoveryTargetCurrent(runKey, target, serviceId),
    adoptRunCredentialRevision: (input) =>
      targets.adoptExactCredentialRevisionForRun(input),
    resolveRunCredentialRevisionTarget: (input) =>
      targets.resolveExactRunCredentialRevisionTarget(input),
    resolveDaemonAuthBridge,
    resolveRunMaterializedRoot: ({ runKey, agentId }) =>
      resolveConnectedServiceMaterializedRootDir({
        baseDir,
        agentId,
        materializationKey: runKey,
      }),
    createAdoptedRootCleanup: () => null,
    captureRunnerIdentity: async ({ runId: requestedRunId }) =>
      requestedRunId
        ? {
            identity: runnerIdentity,
            parentSessionId: runnerParentSessionId,
            requesterAccountId: requesterAttribution.accountId,
            usageLimitRecoveryPreference: (await readRetainedExecutionRunRecord(requestedRunId))?.state.launch?.usageLimitRecoveryPreference,
            isCurrent: () => runnerCurrent,
          }
        : null,
    acquireAgentPurposeContributions: async ({ agentId }) => {
      const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
      return {
        contributions: lease.registry.contributes,
        isCurrent: () =>
          pluginReloadController.isRuntimeRegistryCurrent(lease.registry),
        release: lease.release,
        resolveAgentContributionIdentity: async () => {
          const identity =
            lease.registry.contributes.agentDefinitionsById.get(
              agentId,
            )?.identity;
          const sourceCustody =
            identity &&
            lease.registry.readPluginSourceCustody?.(identity.pluginId);
          return identity && sourceCustody
            ? { ...identity, sourceCustody }
            : null;
        },
      };
    },
    purposeBindingOwner: {
      activatePurposeBindings: async (input) => {
        const lease = await purposes.activatePurposeBindings(input);
        requestAuth = lease.requestAuth;
        return { lease };
      },
    },
    requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(),
    resolveRequestAuthHttpPort: () => 42427,
    createRedactionLease: () => ({ add() {}, close() {} }),
    clearTerminalCleanupReceipt: async () => undefined,
  });
  const bridge = createBridge(runtimeTargetRegistry, purposeOwner);
  const materialize = async (
    requestedRunId = runId,
  ): Promise<Materialization> => {
    const result = await bridge.materialize({
      activationId: randomUUID(),
      runId: requestedRunId,
      runnerPid,
      agentId: 'codex',
      cwd: root,
      modelId,
      connectedServices: {
        v: 2,
        bindingsByServiceId: {
          [serviceId]: {
            source: 'connected',
            selection: 'group',
            groupId: 'pool',
          },
        },
      },
    });
    if (!result.ok)
      throw Object.assign(new Error(result.errorMessage), {
        executionRunErrorCode: result.errorCode,
      });
    return result;
  };
  const classification = (materialization: Materialization) => {
    const selection = readConnectedServiceChildSelectionsFromEnv(
      materialization.env,
    )?.get(serviceId);
    if (selection?.kind !== 'group')
      throw new Error('Expected materialized pool selection');
    const failure = authAdapter.classifyRuntimeAuthFailure({
      target: { agentId: 'codex' },
      error: { message: `model '${modelId}' is not enabled in rustponsesapi` },
      selection,
    });
    if (!failure)
      throw new Error(
        'Expected admitted Codex model-entitlement classification',
      );
    // The synthetic Agent process attests the identity it read from the real
    // materialized environment, as the Codex turn-failure producer does.
    return {
      ...failure,
      groupGeneration: selection.generation,
      expectedCredentialRevision: selection.credentialRevision,
    };
  };
  return {
    bridge,
    coordinator,
    materialize,
    checkOwnBroker() {
      checkOwnBroker = true;
      return installedBrokerOrigin;
    },
    createRestartedDaemon() {
      const targets = new ConnectedServiceRuntimeRegistry();
      return { bridge: createBridge(targets, createPurposeOwner()), targets };
    },
    releaseRunOwner: (runBridge: typeof bridge) => runBridge.releaseForRunnerExit({ runnerPid, runnerIdentity }),
    classification,
    commits,
    credentialReads,
    engine,
    root,
    baseDir,
    credentials,
    established,
    accountSettings,
    promptCredentials,
    setRunnerParentSessionId(sessionId: string | null) {
      runnerParentSessionId = sessionId;
    },
    saveSignIn(value: typeof savedSignIn) {
      savedSignIn = value;
    },
    exhaustFirstAccount() {
      currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
        ...currentGroup,
        members: currentGroup.members.map((member, index) => index === 0
          ? { ...member, state: { ...member.state, quotaExhaustedUntilMs: nowMs + 60_000 } }
          : member),
      });
    },
    api,
    records,
    credentialRevisions,
    credentialMetadata,
    readCredential,
    runtimeTargetRegistry,
    purposeOwner,
    subscriptionPurpose: subscription.purpose,
    resolveDaemonAuthBridge,
    captureSessionAuthority: () => ({
      identity: runnerIdentity,
      isCurrent: () => runnerCurrent,
    }),
    qualifiedConnectedAccountApi: {
      readGroup: async () => currentGroup,
      listAccounts: async () => accounts,
    },
    setRefreshCoordinator: (value: ConnectedServiceRefreshCoordinator) => {
      nativeRefreshCoordinator = value;
    },
    providerExchanges: () => providerExchanges,
    providerFetch,
    holdCredentialRead() {
      let reportEntered!: (signal?: AbortSignal) => void;
      let resume!: () => void;
      const entered = new Promise<AbortSignal | undefined>((resolve) => {
        reportEntered = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        resume = resolve;
      });
      credentialGate = {
        async entered(signal) {
          reportEntered(signal);
          await new Promise<void>((resolve, reject) => {
            const aborted = () => reject(signal?.reason);
            signal?.addEventListener('abort', aborted, { once: true });
            if (signal?.aborted) aborted();
            pending
              .then(resolve)
              .finally(() => signal?.removeEventListener('abort', aborted));
          });
        },
      };
      return {
        entered,
        resume() {
          credentialGate = null;
          resume();
        },
      };
    },
    holdProviderExchange() {
      let resume!: () => void;
      const entered = new Promise<void>((resolve) => {
        providerEntered = resolve;
      });
      providerGate = new Promise<void>((resolve) => {
        resume = resolve;
      });
      return {
        entered,
        resume: () => {
          resume();
          providerGate = null;
          providerEntered = null;
        },
      };
    },
    runtimeRegistry: runtimeLease.registry,
    prepareAgentNativeLaunch,
    recoveryScheduler,
    reportUsageLimit: async (resetAtMs: number, materialization: Materialization,
      moved?: Readonly<{ profileId: string; groupGeneration: number }>) => {
      const { profileId, groupId, groupGeneration, expectedCredentialRevision } = { ...classification(materialization), ...moved };
      const authority = requestAuth;
      if (!authority || !profileId || !groupId || groupGeneration == null || !expectedCredentialRevision) {
        throw new Error('Expected the Run’s connected account lease and pool selection');
      }
      const { CONNECTED_ACCOUNT_REQUEST_AUTH_LEAF_POLICY_SOURCE } = await import(
        '../../../../../../packages/plugin-sdk/src/connected-accounts/requestAuth');
      const report = new Function('reportConnectedAccountQuotaFailure',
        CONNECTED_ACCOUNT_REQUEST_AUTH_LEAF_POLICY_SOURCE + '\nreturn requestAuthReportExactFailure;')(
        ({ normalizedFailure }: { normalizedFailure: ConnectedAccountRequestAuthRecoveryInput['failure'] }) =>
          applyConnectedAccountRequestAuthRecovery({
            resolved: {
              account: { service, accountId: profileId },
              group: { groupId, generation: groupGeneration },
              credentialRevision: expectedCredentialRevision,
            },
            failure: normalizedFailure,
            refreshCredential: async () => false,
            switchAfterClassifiedFailure: async () => ({ status: 'no_eligible_member', resetsAtMs: resetAtMs }),
            recordTemporaryRetry: async () => ({ status: 'recorded' }),
            onClassifiedFailure: async (failure) => {
              bridge.recordRequestAuthUsageLimit(authority, { ...failure, serviceId });
            },
          }));
      await report(new Response(JSON.stringify({ error: {
        type: 'usage_limit_reached', resets_at: resetAtMs / 1000,
      } }), { status: 429, headers: { 'content-type': 'application/json' } }),
      'https://chatgpt.com/backend-api/codex/responses', {});
    },
    nextRecoveryArmed: () =>
      new Promise<void>((resolve) => {
        reportArmed = resolve;
      }),
    setRecoveryClock: (value: number) => {
      nowMs = value;
    },
    setRecoveryContinuation: (
      mode: 'off' | 'standard' | 'custom',
      prompt: string | null = null,
    ) => {
      recoveryResumePromptMode = mode;
      recoveryCustomResumePrompt = prompt;
    },
    exhaustPoolUntil: (resetAtMs: number) => {
      currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
        ...currentGroup,
        members: currentGroup.members.map((member) => ({
          ...member,
          state: { ...member.state, cooldownUntilMs: resetAtMs },
        })),
      });
    },
    group: () => currentGroup,
    async switchPoolManually(connectedAccountId: string) {
      const connectedServiceAction = createCliConnectedServiceAction({
        credentials, serverId: requesterAttribution.serverId, serverHttpBaseUrl: nativeHomeOrigin,
        resolveHeaders: () => ({ Authorization: `Bearer ${credentials.token}` }),
        callMachineAction: async () => { throw new Error('Pool mutations use Home'); },
      });
      const action = createActionExecutor({ ...createUnavailableActionTransportDeps(), connectedServiceAction });
      const { ref: group, incarnation: expectedIncarnation, generation: expectedGeneration } = currentGroup;
      expect(await action.execute('connectedServices.pools.switchNow', {
        group, connectedAccountId, expectedIncarnation, expectedGeneration,
      }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } })).toMatchObject({ ok: true });
      // Deliver the Home invalidation through the same scheduler entry point as the daemon projection.
      await recoveryScheduler.wakeMatchingPoolRecoveries({ store: accountUsageStore, serviceId, groupId: group.groupId });
    },
    revokeRunner: () => {
      runnerCurrent = false;
    },
    parentApplications: () => parentApplications,
    returnInvalidRecoveryGroup() {
      invalidRecoveryGroup = true;
    },
    requireUnavailableQuotaProbe() {
      quotaProbeUnavailable = true;
    },
    blockActiveModel() {
      currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
        ...currentGroup,
        members: currentGroup.members.map((member) => ({
          ...member,
          state:
            'connectedAccountId' in member && member.connectedAccountId === currentGroup.activeConnectedAccountId
              ? {
                  ...member.state,
                  modelUnavailableUntilMsByModelId: {
                    [modelId]: nowMs + 60_000,
                  },
                }
              : member.state,
        })),
      });
    },
    blockModelFor(profileIds: readonly string[]) {
      currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
        ...currentGroup,
        members: currentGroup.members.map((member) => ({
          ...member,
          state: 'connectedAccountId' in member && profileIds.includes(member.connectedAccountId)
            ? {
                ...member.state,
                modelUnavailableUntilMsByModelId: { [modelId]: nowMs + 60_000 },
              }
            : member.state,
        })),
      });
    },
    useCommittedPurposeSelection() { readCommittedPurposeSelection = true; },
    advanceGroupGeneration(activeConnectedAccountId = currentGroup.activeConnectedAccountId, removed: readonly string[] = []) {
      currentGroup = QualifiedConnectedAccountGroupV4Schema.parse({
        ...currentGroup,
        activeConnectedAccountId,
        generation: currentGroup.generation + 1,
        members: currentGroup.members.filter(member => !isOwnedQualifiedConnectedAccountGroupMemberV4(member)
          || !removed.includes(member.connectedAccountId)),
      });
    },
    reset() {
      checkOwnBroker = false;
      installedBrokerOrigin.mockClear();
      readCommittedPurposeSelection = false;
      savedSignIn = null;
      runnerParentSessionId = null;
      quotaProbeUnavailable = false;
      invalidRecoveryGroup = false;
      parentApplications = 0;
      credentialGate = null;
      nowMs = 1_000;
      reportArmed = null;
      recoveryResumePromptMode = 'standard';
      recoveryCustomResumePrompt = null;
      currentGroup = initialGroup;
      runnerCurrent = true;
      commits.length = 0;
      credentialReads.length = 0;
      for (const [profileId, record] of initialRecords) {
        records.set(profileId, record);
        credentialRevisions.set(profileId, revision);
        credentialMetadata.set(profileId, { scopes: [] });
      }
      providerExchanges = 0;
      nativeRefreshCoordinator = null;
      providerGate = null;
      providerEntered = null;
    },
    release: () => bridge.releaseForRunnerExit({ runnerPid, runnerIdentity }),
    async close() {
      await bridge.releaseForRunnerExit({ runnerPid, runnerIdentity });
      await runtimeLease.release();
      recoveryScheduler.dispose();
      await pluginReloadController.shutdown({ timeoutMs: 5_000 });
      restoreNativeHome();
      await nativeHome.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe('composed finite Run model recovery', () => {
  let scenario: Awaited<ReturnType<typeof createScenario>>;
  beforeAll(async () => {
    scenario = await createScenario();
  });
  beforeEach(() => {
    scenario.reset();
  });
  afterEach(async () => {
    try {
      await scenario?.release();
    } finally {
      try {
        await Promise.all([...codexProcessCleanups].map((cleanup) => cleanup()));
      } finally {
        codexProcessCleanups.clear();
        vi.unstubAllGlobals();
      }
    }
  });
  afterAll(async () => {
    await scenario?.close();
  });
  it('opens the moved sign-in for a detached Run', async () => {
    scenario.credentialMetadata.set('first', { secretLocation: 'broker', kind: 'oauth', scopes: [] });
    const materialized = await scenario.materialize('broker-detached-run');
    const auth = JSON.parse(await readFile(join(materialized.env.CODEX_HOME!, 'auth.json'), 'utf8'));
    expect(auth.tokens).toMatchObject({ access_token: 'broker-run-access', refresh_token: '' });
  });

  it.each(['local', 'broker'] as const)('projects a detached Run’s %s account onto its admitted native target', async (location) => {
    if (location === 'broker') scenario.credentialMetadata.set('first', { secretLocation: 'broker', kind: 'oauth', scopes: [] });
    const home = join(scenario.root, 'member');
    const memberIdentity = { ...deriveAgentIsolationMemberIdentity({
      requester: requesterAttribution, homeServerIdentityId: requesterAttribution.serverId,
    }), home, agentUid: 65534, agentGid: 65534 };
    const runtimeHome = join(home, 'operation');
    const received = vi.fn<Parameters<typeof scenario.bridge.materializeForMember>[1]['receive']>();
    const result = await scenario.bridge.materializeForMember({
      runId, runnerPid, agentId: 'codex', cwd: scenario.root, modelId,
      connectedServices: { v: 2, bindingsByServiceId: {
        [serviceId]: { source: 'connected', selection: 'group', groupId: 'pool' },
      } },
    }, { target: { memberIdentity, runtimeHome }, receive: received });

    expect(result).toMatchObject({ ok: true });
    expect(result).not.toHaveProperty('result.agentLaunchMaterials');
    expect(received).toHaveBeenCalledOnce();
    const [material] = received.mock.calls[0]!;
    expect(material.memberIdentity).toBe(memberIdentity);
    expect(material.environment.CODEX_HOME).toBe(join(runtimeHome, 'native-home'));
    const auth = material.selectedMaterials.find(file => file.relativePath === 'native-home/auth.json');
    expect(auth).toBeDefined();
    expect(JSON.parse(Buffer.from(auth!.contentBase64, 'base64').toString('utf8')).tokens.account_id)
      .toBe(location === 'broker' ? 'broker-run-account' : 'test-account-first');
  });
  it('refuses the installed Broker sign-in for a Workflow member with another requester', async () => {
    scenario.credentialMetadata.set('first', { secretLocation: 'broker', kind: 'oauth', scopes: [] });
    const readInstalledBrokerOrigin = scenario.checkOwnBroker();
    const requester = { ...requesterAttribution, accountId: 'workflow-requester' };
    const home = join(scenario.root, 'foreign-member');
    const memberIdentity = { ...deriveAgentIsolationMemberIdentity({
      requester, homeServerIdentityId: requester.serverId,
    }), home, agentUid: 65534, agentGid: 65534 };
    const receive = vi.fn<Parameters<typeof scenario.bridge.materializeForMember>[1]['receive']>();
    const refused = await scenario.bridge.materializeForMember({
      runId, runnerPid, agentId: 'codex', cwd: scenario.root, modelId,
      connectedServices: { v: 2, bindingsByServiceId: {
        [serviceId]: { source: 'connected', selection: 'group', groupId: 'pool' },
      } },
    }, { target: { memberIdentity, runtimeHome: join(home, 'operation') }, receive });

    expect(refused).toMatchObject({ ok: false });
    expect(receive).not.toHaveBeenCalled();
    expect(readInstalledBrokerOrigin).not.toHaveBeenCalled();
  });

  it('starts repeated Runs from committed pool authority without applying a generation to the parent Session', async () => {
    scenario.blockActiveModel();
    for (let index = 0; index < 3; index += 1) {
      const result = await scenario.materialize(`parent-selection-${index}`);
      expect(
        readConnectedServiceChildSelectionsFromEnv(result.env)?.get(serviceId),
      ).toMatchObject({
        kind: 'group',
        activeProfileId: 'second',
        generation: 8,
      });
    }
    expect(scenario.commits).toEqual(['second']);
    expect(scenario.parentApplications()).toBe(0);
  });
  async function withCodexRunOwner(
    run: (
      input: Readonly<{
        owner: ExecutionRunHostBridge;
        action: ReturnType<typeof createExecutionRunRpcActionExecutor>;
        processes: Awaited<ReturnType<typeof createCodexProcessBoundary>>[];
        materializations: Materialization[];
        results: ConnectedServiceRunMaterializationHandlerResult[];
        firstInput: Promise<void>;
        recordInitialRollout(): Promise<void>;
        restartDaemon(): Promise<void>;
      }>,
    ) => Promise<void>,
    beforeGenerationCheck?: (materializationIndex: number) => void,
    parentProvider: 'claude' | 'codex' = 'codex',
    parentHost = createParentSessionInteractionHost(leadSessionId, scenario.root),
    beforeMaterialize?: (completedOpenings: number) => void,
    processHooks?: Readonly<{
      beforeNativeLaunch?: (opening: number) => Promise<void>;
      beforeReply?: (opening: number, method: string) => Promise<void>;
    }>,
  ) {
    scenario.setRunnerParentSessionId(parentProvider === 'claude' ? leadSessionId : null);
    const processes: Awaited<ReturnType<typeof createCodexProcessBoundary>>[] = [];
    const materializations: Materialization[] = [];
    const results: ConnectedServiceRunMaterializationHandlerResult[] = [];
    async function recordInitialRollout() {
      const rollout = join(materializations[0].env.CODEX_HOME!, 'sessions', '2026', '09', '07',
        `rollout-2026-09-07T12-00-00-${codexProcessThreadId}.jsonl`);
      await mkdir(dirname(rollout), { recursive: true });
      await writeFile(rollout, JSON.stringify({
        type: 'session_meta', payload: { id: codexProcessThreadId, cwd: scenario.root },
      }) + '\n');
    }
    let inputStarted!: () => void;
    const firstInput = new Promise<void>((resolve) => {
      inputStarted = resolve;
    });
    const createServices =
      scenario.runtimeRegistry.createAgentInvocationServices;
    if (!createServices)
      throw new Error('Admitted Codex invocation services unavailable');
    const registry = await resolveCliEngineRegistry({
      runtimeRegistry: {
        ...scenario.runtimeRegistry,
        async createAgentInvocationServices(input) {
          const services = await createServices.call(
            scenario.runtimeRegistry,
            input,
          );
          const opening = processes.length;
          const { beforeNativeLaunch, beforeReply } = processHooks ?? {};
          const process = await createCodexProcessBoundary(beforeNativeLaunch ? async (...args) => {
            await beforeNativeLaunch(opening);
            return await scenario.prepareAgentNativeLaunch(...args);
          } : scenario.prepareAgentNativeLaunch, false, (method) => {
            if (method === 'turn/start') inputStarted();
          }, beforeReply && (method => beforeReply(opening, method)));
          processes.push(process);
          return { ...services, exec: process.exec };
        },
      },
    });
    const profileCatalog = await registry.resolveExecutionRunProfileCatalog({
      resolveAgentIdentity: () => ({
        pluginId: 'happier.agent.codex',
        localId: 'codex',
      }),
    });
    let daemon = { bridge: scenario.bridge, targets: scenario.runtimeTargetRegistry };
    const createControl = () => createDaemonControlApp({
      getChildren: () => [],
      machineId: 'fixture-machine',
      controlToken: 'ensure-control',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'unused',
      }),
      requestShutdown() {},
      onHappySessionWebhook() {},
      verifyRunMaterializeToken: (token) =>
        token === deriveConnectedServiceRunMaterializeToken('ensure-control'),
      materializeConnectedServicesForExecutionRun: async (...args) => {
        beforeMaterialize?.(results.length);
        const result = await daemon.bridge.materialize(...args);
        results.push(result);
        if (result.ok) materializations.push(result);
        return result;
      },
      refreshConnectedServiceRuntimeAuthForExecutionRun:
        daemon.bridge.refreshRuntimeAuth,
      recoverConnectedServiceRuntimeFailureForExecutionRun:
        daemon.bridge.recoverRuntimeFailure,
      checkConnectedServicesGenerationForExecutionRun: async ({
        runId,
        runnerPid,
      }) => {
        const target =
          daemon.targets.getRunTargetByRunKey(runId);
        if (!target || target.pid !== runnerPid)
          return { ok: true, current: false };
        beforeGenerationCheck?.(materializations.length - 1);
        return await readExecutionRunConnectedServiceGenerationCurrent({ runId, target, api: scenario.qualifiedConnectedAccountApi });
      },
      releaseConnectedServicesForExecutionRun: daemon.bridge.release,
    });
    let app = createControl();
    const startDaemon = async () => {
      // Do not wait for an idle release connection when replacing the control server.
      app.server.keepAliveTimeout = 100;
      const address = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
      writeDaemonState({
        pid: process.pid,
        httpPort: Number(address.port),
        controlToken: 'ensure-control',
        startedAt: Date.now(),
        startedWithCliVersion: '0.3.0',
      });
    };
    const restartDaemon = async () => {
      app.server.closeAllConnections();
      await app.close();
      daemon = scenario.createRestartedDaemon();
      app = createControl();
      await startDaemon();
    };
    vi.stubEnv('HAPPIER_HOME_DIR', scenario.root);
    reloadConfiguration();
    const owner = new ExecutionRunHostBridge({
      runtimeAccountId: requesterAttribution.accountId,
      cwd: scenario.root,
      happyHomeDir: scenario.root,
      parentProvider,
      ...(parentProvider === 'claude' ? {
        sessionInteractionHost: parentHost,
      } : {}),
      sendAcp: async () => {},
      resolveRunReportPolicy: async () => ({ preset: 'important' }),
      checkConnectedServicesGenerationCurrent: async ({
        runId,
        registration,
        signal,
      }) => {
        const generation = await checkExecutionRunConnectedServicesGenerationCurrent(
          { runId, runnerPid: process.pid, registration }, { signal },
        );
        return generation.ok ? generation : { current: false };
      },
      resolveExecutionRunProfileCatalog: async () => ({
        profileCatalog,
        engineRegistry: registry,
      }),
    });
    const action = createExecutionRunRpcActionExecutor({
      manager: owner,
      context: { cwd: scenario.root, sessionId: null },
      isExecutionRunsEnabled: () => true,
      policy: resolveExecutionRunPolicy({
        defaults: {
          boundedTimeoutMs: null,
          reviewBoundedTimeoutMs: null,
          maxTurns: null,
        },
      }),
    });
    try {
      await startDaemon();
      await run({ owner, action, processes, materializations, results, firstInput, recordInitialRollout, restartDaemon });
    } finally {
      await owner.dispose();
      await app.close();
      if (daemon.bridge !== scenario.bridge) await scenario.releaseRunOwner(daemon.bridge);
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  }

  async function startDetachedCodex(
    owner: ExecutionRunHostBridge,
    runClass: 'bounded' | 'long_lived' = 'long_lived',
    accountSettings?: Awaited<ReturnType<typeof createScenario>>['accountSettings'],
  ) {
    return await owner.start({
      accountSettings,
      requesterWorkAttributionV1: requesterAttribution,
      sessionId: null,
      intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Initial connected input',
      permissionMode: 'read_only',
      modelId,
      retentionPolicy: 'resumable',
      runClass,
      ioMode: 'request_response',
      connectedServices: {
        v: 2,
        bindingsByServiceId: {
          [serviceId]: {
            source: 'connected',
            selection: 'group',
            groupId: 'pool',
          },
        },
      },
    });
  }

  async function startCodexHelper(owner: ExecutionRunHostBridge) {
    return await owner.start({
      requesterWorkAttributionV1: requesterAttribution,
      sessionId: leadSessionId,
      intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Initial helper input',
      childSelection: 'agentDefault',
      promptCredentials: scenario.promptCredentials,
      accountSettings: scenario.accountSettings,
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
    });
  }

  async function waitForHelperInput(owner: ExecutionRunHostBridge, runId: string, firstInput: Promise<void>) {
    await Promise.race([
      firstInput,
      owner.waitForTerminal(runId).then(() => {
        throw new Error(`Helper stopped before sending input: ${owner.get(runId)?.error?.code}`);
      }),
    ]);
  }

  it('starts a Claude lead’s Codex helper on the saved pool’s next account when the first is exhausted', async () => {
    scenario.saveSignIn('pool');
    scenario.exhaustFirstAccount();
    await withCodexRunOwner(async ({ owner, processes, firstInput }) => {
      const { runId } = await startCodexHelper(owner);
      await waitForHelperInput(owner, runId, firstInput);
      expect(processes.flatMap(({ rpcRequests }) => rpcRequests
        .filter(({ method }) => method === 'account/login/start').map(({ params }) => params)))
        .toEqual([expect.objectContaining({ chatgptAccountId: 'test-account-second' })]);
      processes[0].answer('Answer from the next pool account');
      await owner.waitForTerminal(runId);
      expect(owner.get(runId)?.status).toBe('succeeded');
    }, undefined, 'claude');
  });

  it('reopens the same helper with its original pool sign-in after the daemon restarts with a changed default', async () => {
    scenario.saveSignIn('pool');
    scenario.exhaustFirstAccount();
    await withCodexRunOwner(async ({ owner, processes, materializations, firstInput, recordInitialRollout, restartDaemon }) => {
      const { runId } = await startCodexHelper(owner);
      await waitForHelperInput(owner, runId, firstInput);
      expect(processes[0].rpcRequests.find(({ method }) => method === 'account/login/start')?.params)
        .toMatchObject({ chatgptAccountId: 'test-account-second' });
      await recordInitialRollout();

      scenario.saveSignIn('third');
      await restartDaemon();
      processes[0].answer('The in-flight turn completed after the restart');
      await owner.waitForTerminal(runId);
      expect(owner.get(runId)?.status).toBe('succeeded');

      const beforeResume = materializations.length;
      const continued = await owner.send(runId, { resume: true, message: 'Continue the same helper', localInputId: 'after-daemon-restart' });
      expect(continued.ok, JSON.stringify(continued)).toBe(true);
      expect(materializations).toHaveLength(beforeResume + 1);

      const resumed = processes[1];
      await vi.waitFor(() => expect(resumed.rpcRequests.some(({ method }) => method === 'turn/start')).toBe(true));
      expect(resumed.rpcRequests.find(({ method }) => method === 'account/login/start')?.params)
        .toMatchObject({ chatgptAccountId: 'test-account-second' });
      expect(resumed.rpcRequests.find(({ method }) => method === 'thread/resume')?.params)
        .toMatchObject({ threadId: codexProcessThreadId });
      resumed.answer('Still using the admitted sign-in');
      await vi.waitFor(() => expect(owner.get(runId)?.inputTurns?.last)
        .toMatchObject({ state: 'completed', result: { kind: 'text', value: 'Still using the admitted sign-in' } }));
    }, undefined, 'claude');
  });

  it.each([
    { title: 'sends waiting messages in order when the pool moves during Codex purpose materialization', race: 'move' },
    { title: 'keeps waiting messages visible with the fresh refusal when the pool members are removed', race: 'remove' },
    { title: 'keeps waiting messages queued when the pool moves during both openings and sends them on reconciliation', race: 'move twice' },
  ] as const)('$title', { timeout: 60_000 }, async ({ race }) => {
    scenario.saveSignIn('pool');
    scenario.useCommittedPurposeSelection();
    const pending: ExecutionRunAdmittedPendingInputV1[] = [];
    const delivering = new Map<string, ExecutionRunAdmittedPendingInputV1>();
    const blocked = new Map<string, { row: ExecutionRunAdmittedPendingInputV1; causeCode?: string }>();
    const accepted: string[] = [];
    let binding: ExecutionRunPendingInputBinding | undefined;
    const parent = createParentSessionInteractionHost(leadSessionId, scenario.root);
    const parentHost: NativeAgentSessionInteractionHostBinding = {
      ...parent,
      session: {
        ...parent.session,
        enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true }),
        listExecutionRunPendingDeliveryStatuses: async () => pending.map(row => ({
          localId: row.localId!, status: 'queued', deliveryStatus: { status: 'queued' },
          requestedAction: row.pendingRequestedAction,
        })),
        blockExecutionRunPendingDelivery: async (_runId, localId, cause) => {
          const index = pending.findIndex(row => row.localId === localId);
          if (index < 0) return false;
          blocked.set(localId, { row: pending.splice(index, 1)[0], ...(cause ? { causeCode: cause.code } : {}) });
          return true;
        },
        bindExecutionRunPendingInput: (next) => {
          binding = next;
          return {
            getMetadataSnapshot: parent.session.getMetadataSnapshot,
            waitForMetadataUpdate: async () => await new Promise<boolean>(() => undefined),
            shouldAttemptPendingMaterialization: () => pending.length > 0,
            reconcilePendingProviderInputCustodyBeforeMaterialization: async () => true,
            materializeNextPendingMessageSafely: async () => {
              // The Home keeps enqueue requests queued while a provider turn is active.
              if (next.foregroundState() !== 'ready') return { type: 'no_pending' };
              const row = pending.shift();
              if (!row) return { type: 'no_pending' };
              delivering.set(row.localId!, row);
              if (!next.consume(row)) throw new Error('Pending input was refused by the fixture consumer');
              return { type: 'materialized', localId: row.localId!, seq: null, content: null };
            },
            releaseUndeliveredInput: (localId) => {
              const row = delivering.get(localId);
              if (!row) return;
              delivering.delete(localId);
              pending.unshift(row);
            },
            runPendingInputWithAdmission: async (signal, operation) => signal.aborted ? undefined : await operation(),
            returnInputForPreparation: async (localId) => {
              const row = delivering.get(localId);
              if (!row) return false;
              delivering.delete(localId);
              pending.unshift(row);
              return true;
            },
            observeProviderInputSettlement: async (outcome) => {
              if (outcome.kind === 'accepted') {
                delivering.delete(outcome.localId);
                accepted.push(outcome.localId);
              }
              return true;
            },
            readHomeConnection: () => 1,
            waitForHomeConnection: async () => {},
            readDurableProviderInputAcceptanceV1: async (localId) => accepted.includes(localId) ? 'accepted' : 'unknown',
            dispose: () => {},
          };
        },
      },
    };
    const enqueue = (localId: string, text: string) => {
      pending.push({
        role: 'user', content: { type: 'text', text }, localId,
        authorAccountId: requesterAttribution.accountId, inputAdmissionReceipt: null,
        pendingProviderAction: 'send', pendingRequestedAction: { v: 1, kind: 'enqueue' },
      });
      binding?.wake?.();
    };

    await withCodexRunOwner(async ({ owner, processes, firstInput, recordInitialRollout, results }) => {
      const { runId } = await owner.start({
        requesterWorkAttributionV1: requesterAttribution, sessionId: leadSessionId,
        intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        initialInput: { kind: 'deferred_session_pending' },
        childSelection: 'agentDefault', promptCredentials: scenario.promptCredentials,
        accountSettings: scenario.accountSettings, permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      });
      await vi.waitFor(() => expect(binding).toBeDefined(), { timeout: 10_000 });
      const initialId = resolveExecutionRunInitialInputLocalId(runId);
      enqueue(initialId, 'Question before switching');
      await waitForHelperInput(owner, runId, firstInput);
      await recordInitialRollout();
      processes[0].answer('Answer before switching');
      await vi.waitFor(() => expect(owner.getPublic(runId)).toMatchObject({
        turnInFlight: false, inputTurns: { last: { state: 'completed', inputIds: [initialId] } },
      }));

      scenario.advanceGroupGeneration('second');
      let activated = false;
      let moves = 0;
      const observePhase = vi.spyOn(logger, 'infoFile').mockImplementation((_message, fields) => {
        if (typeof fields !== 'object' || fields === null || !('phase' in fields) || !('status' in fields)) return;
        if (fields.phase === 'purpose_activation' && fields.status === 'completed') activated = true;
        if (fields.phase !== 'materialization_binding_before' || fields.status !== 'started') return;
        if (moves === 0) {
          expect(activated).toBe(true);
          scenario.advanceGroupGeneration('third', race === 'remove' ? ['second'] : []);
          moves += 1;
          activated = false;
        } else if (moves === 1 && race === 'move twice') {
          expect(activated).toBe(true);
          scenario.advanceGroupGeneration('first');
          moves += 1;
        }
      });
      try {
        enqueue('first-waiting', 'First waiting question');
        enqueue('second-waiting', 'Second waiting question');
        const turns = () => processes.flatMap(({ rpcRequests }) =>
          rpcRequests.filter(({ method }) => method === 'turn/start').map(({ params }) => params));
        const overtaken = { ok: false, errorCode: EXECUTION_RUN_ACCOUNTS_CHANGED,
          errorMessage: expect.stringMatching(/account changed.*nothing was started.*start it again/i) };
        const waitingIds = ['first-waiting', 'second-waiting'];
        if (race === 'remove') {
          await vi.waitFor(() => {
            expect(results.slice(1)).toMatchObject([overtaken, {
              ok: false, errorCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.noEligibleMember,
              failureCause: { code: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.noEligibleMember },
            }]);
            expect([...blocked.keys()]).toEqual(waitingIds);
          }, { timeout: 10_000 });
          expect([...blocked.values()].map(({ row, causeCode }) => ({ content: row.content, causeCode }))).toEqual([
            { content: { type: 'text', text: 'First waiting question' }, causeCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.noEligibleMember },
            { content: { type: 'text', text: 'Second waiting question' }, causeCode: CONNECTED_SERVICE_RUN_MATERIALIZATION_ERROR_CODES.noEligibleMember },
          ]);
          expect(delivering.size).toBe(0);
          expect(accepted).toEqual([initialId]);
          expect(processes).toHaveLength(1);
          expect(turns()).toHaveLength(1);
          return;
        }
        if (race === 'move twice') {
          await vi.waitFor(() => {
            expect(results.slice(1)).toMatchObject([overtaken, overtaken]);
            expect(owner.listPublicForRequest(RUNNER_REPLACEMENT_RUN_LIST_REQUEST, leadSessionId,
              requesterAttribution, undefined, undefined)?.runs).toContainEqual(expect.objectContaining({
              runId, status: 'running', turnInFlight: false,
            }));
          }, { timeout: 10_000 });
          expect(pending.map(row => row.localId)).toEqual(waitingIds);
          expect(blocked.size).toBe(0);
          expect(delivering.size).toBe(0);
          expect(accepted).toEqual([initialId]);
          expect(processes).toHaveLength(1);
          expect(turns()).toHaveLength(1);
          await owner.reconcilePendingExecutionRunTarget(runId);
        }
        const firstWaiting = await Promise.race([
          vi.waitFor(() => expect(turns()).toHaveLength(2), { timeout: 10_000 }).then(() => 'sent'),
          owner.waitForTerminal(runId).then(() => owner.get(runId)?.error),
        ]);
        expect(moves).toBe(race === 'move twice' ? 2 : 1);
        expect(firstWaiting).toBe('sent');
        const newest = processes.at(-1)!;
        expect(newest.rpcRequests.find(({ method }) => method === 'account/login/start')?.params)
          .toMatchObject({ chatgptAccountId: race === 'move twice' ? 'test-account-first' : 'test-account-third' });
        newest.answer('First answer from newest account');
        await vi.waitFor(() => expect(turns(), JSON.stringify({
          remaining: pending.map(row => row.localId), accepted, run: owner.getPublic(runId)?.inputTurns,
        })).toHaveLength(3), { timeout: 10_000 });
        newest.answer('Second answer from newest account');
        await vi.waitFor(() => expect(owner.getPublic(runId)).toMatchObject({
          status: 'running', turnInFlight: false, inputTurns: { last: {
            state: 'completed', inputIds: ['second-waiting'], result: { kind: 'text', value: 'Second answer from newest account' },
          } },
        }));
        expect(accepted).toEqual([initialId, 'first-waiting', 'second-waiting']);
        expect(turns()).toMatchObject(['Question before switching', 'First waiting question', 'Second waiting question']
          .map(text => ({ input: [expect.objectContaining({ text: expect.stringContaining(text) })] })));
        expect(newest.rpcRequests.filter(({ method }) => method === 'turn/start')).toHaveLength(2);
      } finally {
        observePhase.mockRestore();
      }
    }, undefined, 'claude', parentHost, (completedOpenings) => {
      if (race === 'remove' && completedOpenings === 2) scenario.advanceGroupGeneration(null, memberIds);
    });
  });

  it('keeps an unselected purpose refusal when an exact account is requested', async () => {
    const credentialReads = scenario.credentialReads.length;
    const refusal = await scenario.purposeOwner.materialize({
      purpose: scenario.subscriptionPurpose, serviceRefs: [service],
      expectedAccount: { service, accountId: 'second' },
      request: { kind: 'environment', keys: ['TOKEN'] },
      signal: new AbortController().signal,
    }).catch((error: unknown) => error);
    expect(refusal).toMatchObject({ code: 'plugin_host_access_resource_not_selected' });
    expect(readPurposePoolSelectionMismatch(refusal)).toBeUndefined();
    expect(scenario.credentialReads).toHaveLength(credentialReads);
  });

  it.each([false, true])('admits a detached Run after a pool change (moves again: %s)', async (movesAgain) => {
    await withCodexRunOwner(async ({ owner, processes, materializations, firstInput }) => {
      const { runId } = await startDetachedCodex(owner);
      const outcome = await Promise.race([
        firstInput.then(() => 'sent'),
        owner.waitForTerminal(runId).then(() => owner.get(runId)?.error?.code),
      ]);
      expect(outcome).toBe(movesAgain ? 'execution_run_connected_service_generation_refresh_required' : 'sent');
      expect(materializations).toHaveLength(2);
      const sendingProcesses = processes.filter(({ rpcRequests }) => rpcRequests.some(({ method }) => method === 'turn/start'));
      expect(sendingProcesses.flatMap(({ rpcRequests }) => rpcRequests.filter(({ method }) => method === 'turn/start')))
        .toHaveLength(movesAgain ? 0 : 1);
      expect(sendingProcesses.map(({ rpcRequests }) =>
        rpcRequests.find(({ method }) => method === 'account/login/start')?.params))
        .toEqual(movesAgain ? [] : [expect.objectContaining({ chatgptAccountId: 'test-account-second' })]);
    }, (materializationIndex) => {
      if (materializationIndex === 0) scenario.advanceGroupGeneration('second');
      if (materializationIndex === 1 && movesAgain) scenario.advanceGroupGeneration('third');
    });
  });

  it('sends a waiting detached input once on the pool account selected during the preceding turn', async () => {
    await withCodexRunOwner(async ({ owner, processes, recordInitialRollout, firstInput }) => {
      const { runId } = await startDetachedCodex(owner);
      await waitForHelperInput(owner, runId, firstInput);
      await recordInitialRollout();

      const signal = new AbortController().signal;
      const waiting = Promise.withResolvers<void>();
      const listen = signal.addEventListener.bind(signal);
      const observeWait = vi.spyOn(signal, 'addEventListener').mockImplementation((...args) => {
        listen(...args);
        if (args[0] === 'abort') waiting.resolve();
      });
      const sent = owner.send(runId, { message: 'Send after the answer', delivery: 'prompt', signal });
      try {
        expect(await Promise.race([waiting.promise.then(() => 'waiting'), sent])).toBe('waiting');
        scenario.advanceGroupGeneration('second');
        processes[0].answer('Answer on the first account');
        expect(await sent).toMatchObject({ ok: true });
        expect(processes).toHaveLength(2);
        expect(processes[0].rpcRequests.filter(({ method }) => method === 'turn/start')).toHaveLength(1);
        expect(processes[1].rpcRequests.filter(({ method }) => method === 'thread/resume'))
          .toMatchObject([{ params: { threadId: codexProcessThreadId } }]);
        expect(processes[1].rpcRequests.find(({ method }) => method === 'account/login/start')?.params)
          .toMatchObject({ chatgptAccountId: 'test-account-second' });
        expect(processes[1].rpcRequests.filter(({ method }) => method === 'turn/start'))
          .toMatchObject([{ params: { input: [expect.objectContaining({ text: 'Send after the answer' })] } }]);
        processes[1].answer('Answer on the second account');
      } finally {
        observeWait.mockRestore();
      }
    });
  });

  it('sends two detached inputs once and in order when the first is starting on a reopened pool account', async () => {
    const starting = Promise.withResolvers<void>();
    const releaseStart = Promise.withResolvers<void>();
    await withCodexRunOwner(async ({ owner, processes, recordInitialRollout, firstInput }) => {
      const { runId } = await startDetachedCodex(owner);
      await waitForHelperInput(owner, runId, firstInput);
      await recordInitialRollout();
      processes[0].answer('Answer on the first account');
      await vi.waitFor(() => expect(owner.getPublic(runId)).toMatchObject({ turnInFlight: false,
        inputTurns: { last: { state: 'completed' } },
      }));

      scenario.advanceGroupGeneration('second');
      const first = owner.send(runId, { message: 'First after reopen', delivery: 'prompt' });
      const secondRequest = new AbortController();
      try {
        expect(await Promise.race([starting.promise.then(() => 'starting'), first])).toBe('starting');

        const waiting = Promise.withResolvers<void>();
        const signal = secondRequest.signal;
        const listen = signal.addEventListener.bind(signal);
        let reservationWaits = 0;
        const observeWait = vi.spyOn(signal, 'addEventListener').mockImplementation((...args) => {
          listen(...args);
          if (args[0] !== 'abort') return;
          reservationWaits += 1;
          waiting.resolve();
          // A settled reservation re-enters this wait before the event loop can advance.
          if (reservationWaits === 2) queueMicrotask(() => secondRequest.abort());
        });
        const second = owner.send(runId, { message: 'Second after reopen', delivery: 'prompt', signal });
        try {
          expect(await Promise.race([waiting.promise.then(() => 'waiting'), second])).toBe('waiting');
          await new Promise<void>(resolve => setImmediate(resolve));
          expect(reservationWaits, 'reservation waits while the first turn/start reply is held').toBe(1);
        } finally {
          observeWait.mockRestore();
        }

        releaseStart.resolve();
        expect(await first).toMatchObject({ ok: true });
        processes[1].answer('Answer to the first input');
        expect(await second).toMatchObject({ ok: true });
        expect(processes).toHaveLength(2);
        expect(processes[0].rpcRequests.filter(({ method }) => method === 'turn/start')).toHaveLength(1);
        expect(processes[1].rpcRequests.filter(({ method }) => method === 'turn/start'))
          .toMatchObject([
            { params: { input: [expect.objectContaining({ text: 'First after reopen' })] } },
            { params: { input: [expect.objectContaining({ text: 'Second after reopen' })] } },
          ]);
        processes[1].answer('Answer to the second input');
      } finally {
        secondRequest.abort();
        releaseStart.resolve();
        await first.catch(() => undefined);
      }
    }, undefined, 'codex', undefined, undefined, {
      async beforeReply(opening, method) {
        if (opening !== 1 || method !== 'turn/start') return;
        starting.resolve();
        await releaseStart.promise;
      },
    });
  });

  it('stops a detached Run while the replacement conversation is opening without sending the input', async () => {
    const opening = Promise.withResolvers<void>();
    const finishOpening = Promise.withResolvers<void>();
    await withCodexRunOwner(async ({ owner, processes, recordInitialRollout, firstInput }) => {
      const { runId } = await startDetachedCodex(owner);
      await waitForHelperInput(owner, runId, firstInput);
      await recordInitialRollout();
      processes[0].answer('Answer before Stop');
      await vi.waitFor(() => expect(owner.getPublic(runId)).toMatchObject({ turnInFlight: false,
        inputTurns: { last: { state: 'completed' } },
      }));

      scenario.advanceGroupGeneration('second');
      const sent = owner.send(runId, { message: 'Do not send this', delivery: 'prompt' });
      try {
        expect(await Promise.race([opening.promise.then(() => 'opening'), sent])).toBe('opening');
        const stopped = owner.stop(runId, undefined, { stoppedByPerson: true });
        await owner.waitForTerminal(runId);
        finishOpening.resolve();
        expect(await stopped).toMatchObject({ ok: true, status: 'cancelled' });
        expect(await sent).toMatchObject({ ok: false });
        expect(owner.getPublic(runId)).toMatchObject({ status: 'cancelled' });
        expect(processes.map(({ rpcRequests }) => rpcRequests.filter(({ method }) => method === 'turn/start').length))
          .toEqual([1, 0]);
      } finally {
        finishOpening.resolve();
      }
    }, undefined, 'codex', undefined, undefined, {
      async beforeNativeLaunch(openingIndex) {
        if (openingIndex !== 1) return;
        opening.resolve();
        await finishOpening.promise;
      },
    });
  });

  it('wakes a detached Codex Run on saved Wait when the person switches its pool', async () => {
    await withCodexRunOwner(async ({ owner, processes, recordInitialRollout, firstInput }) => {
      const settings = accountSettingsParse({ ...scenario.accountSettings, usageLimitRecoveryPreference: 'wait' });
      const { runId } = await startDetachedCodex(owner, 'long_lived', settings);
      await waitForHelperInput(owner, runId, firstInput);
      await recordInitialRollout();

      const parked = scenario.nextRecoveryArmed();
      processes[0].exhaustAccount();
      await Promise.race([parked, owner.waitForTerminal(runId).then(() => {
        throw new Error(`Codex stopped instead of waiting: ${JSON.stringify(owner.get(runId)?.error)}`);
      })]);
      const key = connectedServiceRecoveryScopeKey({ kind: 'run', runId });
      expect(scenario.recoveryScheduler.read(key)).toMatchObject({ status: 'waiting', profileId: 'first' });
      expect(scenario.commits).toEqual([]);
      expect(processes).toHaveLength(1);

      await scenario.switchPoolManually('second');
      await vi.waitFor(() => {
        expect(processes[1]?.rpcRequests.filter(({ method }) => method === 'turn/start')).toHaveLength(1);
      });
      expect(processes[1].rpcRequests.find(({ method }) => method === 'account/login/start')?.params)
        .toMatchObject({ chatgptAccountId: 'test-account-second' });
      expect(processes[0].rpcRequests.filter(({ method }) => method === 'turn/start')).toHaveLength(1);
      expect(scenario.commits).toEqual([]);
      processes[1].answer('recovered on the account chosen by the person');
    });
  });

  it('resumes the same Codex Run with the backup login after an App Server account limit', async () => {
    await withCodexRunOwner(async ({ owner, processes, recordInitialRollout, firstInput }) => {
      const { runId } = await startDetachedCodex(owner);
      await Promise.race([firstInput, owner.waitForTerminal(runId).then(() => {
        throw new Error(`Codex startup failed: ${JSON.stringify(owner.get(runId)?.error)}`);
      })]);
      expect(processes[0].rpcRequests.find(({ method }) => method === 'account/login/start')?.params)
        .toMatchObject({ chatgptAccountId: 'test-account-first' });
      await recordInitialRollout();
      processes[0].exhaustAccount();
      await Promise.race([
        vi.waitFor(() => expect(processes[1]?.rpcRequests.filter(({ method }) => method === 'turn/start')).toHaveLength(1)),
        owner.waitForTerminal(runId).then(() => {
          throw new Error(`Codex recovery failed: ${JSON.stringify(owner.get(runId)?.error)}`);
        }),
      ]);
      const resumed = processes[1];
      expect(resumed.rpcRequests.find(({ method }) => method === 'account/login/start')?.params)
        .toMatchObject({ chatgptAccountId: 'test-account-second' });
      expect(resumed.rpcRequests.filter(({ method }) => method === 'thread/resume'))
        .toMatchObject([{ params: { threadId: codexProcessThreadId } }]);
      expect(resumed.rpcRequests.filter(({ method }) => method === 'turn/start'))
        .toMatchObject([{ params: { input: [expect.objectContaining({ text: 'Continue where you left off' })] } }]);
      expect(processes[0].rpcRequests.filter(({ method }) => method === 'turn/start')).toHaveLength(1);
      resumed.answer('Answer from the backup account');
      await vi.waitFor(() => expect(owner.get(runId)?.inputTurns?.last).toMatchObject({
        state: 'completed', result: { kind: 'text', value: 'Answer from the backup account' },
      }));
      expect(scenario.commits).toEqual(['second']);
    });
  });

  it('names input-coupled recovery through the outer Ensure Actions without admitting ordinary bounded input', async () => {
    await withCodexRunOwner(
      async ({ owner, action, processes, materializations, firstInput }) => {
        const started = await startDetachedCodex(owner, 'bounded');
        await firstInput;
        await processes[0].finish(false);
        await owner.waitForTerminal(started.runId);
        expect(owner.getPublic(started.runId)).toMatchObject({
          lifecycle: { state: 'recoverable_with_input' },
        });
        const before = materializations.length;
        const credentialReads = scenario.credentialReads.length;
        for (const actionId of [
          'execution.run.ensure',
          'execution.run.ensure_or_start',
        ] as const) {
          expect(
            await action.execute(
              actionId,
              { runId: started.runId, resume: true },
              { surface: 'rpc', authority: 'present_user', requesterWorkAttributionV1: requesterAttribution },
            ),
          ).toMatchObject({
            ok: false,
            errorCode: 'execution_run_input_required',
            error: expect.stringContaining('execution.run.send'),
          });
        }
        expect(
          await action.execute(
            'execution.run.send',
            {
              sessionId: null,
              runId: started.runId,
              message: 'Ordinary bounded input must refuse',
              localInputId: 'bounded-ordinary-refusal',
            },
            { surface: 'rpc', authority: 'present_user', requesterWorkAttributionV1: requesterAttribution },
          ),
        ).toMatchObject({
          ok: false,
          errorCode: 'execution_run_invalid_action_input',
          error: expect.stringContaining('resume: true'),
        });
        expect(materializations).toHaveLength(before);
        expect(scenario.credentialReads).toHaveLength(credentialReads);
        expect(processes).toHaveLength(1);
      },
    );
  });

  it('does not materialize a second bounded recovery for a replayed completed local input id', async () => {
    await withCodexRunOwner(
      async ({ owner, action, processes, materializations, firstInput }) => {
        const started = await startDetachedCodex(owner, 'bounded');
        await firstInput;
        await processes[0].finish(false);
        await owner.waitForTerminal(started.runId);
        const before = materializations.length;
        const request = {
          sessionId: null,
          runId: started.runId,
          resume: true,
          message: 'Fresh bounded input',
          localInputId: 'bounded-recovery-input',
        };
        const context = { surface: 'rpc', authority: 'present_user', requesterWorkAttributionV1: requesterAttribution } as const;
        const recovered = await action.execute(
          'execution.run.send',
          request,
          context,
        );
        expect(recovered, JSON.stringify(recovered)).toMatchObject({
          ok: true,
        });
        expect(materializations).toHaveLength(before + 1);
        const resumed = processes.at(-1)!;
        expect(
          resumed.rpcRequests.some(
            (request) => request.method === 'thread/resume',
          ),
        ).toBe(true);
        expect(
          resumed.rpcRequests.some(
            (request) => request.method === 'thread/start',
          ),
        ).toBe(false);
        await vi.waitFor(() =>
          expect(
            resumed.rpcRequests.some(
              (request) => request.method === 'turn/start',
            ),
          ).toBe(true),
        );
        const activeReads = scenario.credentialReads.length;
        expect(
          await action.execute('execution.run.send', request, context),
        ).toMatchObject({
          ok: false,
          errorCode: 'execution_run_invalid_action_input',
        });
        expect(materializations).toHaveLength(before + 1);
        expect(scenario.credentialReads).toHaveLength(activeReads);
        await resumed.finish(false);
        await owner.waitForTerminal(started.runId);
        expect(owner.getPublic(started.runId)).toMatchObject({
          inputTurns: {
            last: {
              state: 'completed',
              inputIds: [request.localInputId],
            },
          },
        });
        const reads = scenario.credentialReads.length;
        const replay = await action.execute(
          'execution.run.send',
          request,
          context,
        );
        expect(materializations).toHaveLength(before + 1);
        expect(scenario.credentialReads).toHaveLength(reads);
        expect(processes).toHaveLength(2);
        expect(replay).toMatchObject({
          ok: false,
          errorCode: 'execution_run_invalid_action_input',
        });
      },
    );
  });

  it.each(['failed', 'stopped'] as const)(
    'explicitly Ensures a %s detached connected Codex Run and completes fresh input',
    async (state) => {
      await withCodexRunOwner(
        async ({ owner, action, processes, materializations, firstInput }) => {
          const started = await startDetachedCodex(owner);
          await Promise.race([
            firstInput,
            owner.waitForTerminal(started.runId).then(() => {
              throw new Error(
                `Initial Codex startup failed: ${JSON.stringify(owner.get(started.runId)?.error)}`,
              );
            }),
          ]);
          expect(
            processes[0].rpcRequests.find(
              (request) => request.method === 'account/login/start',
            )?.params,
          ).toMatchObject({
            accessToken: 'test-access-first',
            chatgptAccountId: 'test-account-first',
          });
          if (state === 'failed') await processes[0].finish(true);
          else await owner.stop(started.runId);
          await vi.waitFor(() =>
            expect(owner.get(started.runId)).toMatchObject({
              status: state === 'stopped' ? 'cancelled' : 'failed',
            }),
          );
          const before = materializations.length;
          const credentialReads = scenario.credentialReads.length;
          expect(
            await owner.send(started.runId, {
              message: 'Ordinary input must refuse',
            }),
          ).toMatchObject({
            ok: false,
            errorCode: 'execution_run_not_allowed',
          });
          expect(materializations).toHaveLength(before);
          expect(scenario.credentialReads).toHaveLength(credentialReads);
          const ensured = await action.execute(
            'execution.run.ensure',
            { runId: started.runId, resume: true },
            { surface: 'cli', authority: 'present_user', requesterWorkAttributionV1: requesterAttribution },
          );
          expect(ensured).toMatchObject({ ok: true });
          expect(materializations).toHaveLength(before + 1);
          expect(materializations.at(-1)?.activationId).not.toBe(
            materializations[0].activationId,
          );
          const resumed = processes.at(-1)!;
          expect(
            resumed.rpcRequests.find(
              (request) => request.method === 'account/login/start',
            )?.params,
          ).toMatchObject({
            accessToken: 'test-access-first',
            chatgptAccountId: 'test-account-first',
          });
          expect(
            resumed.rpcRequests.some(
              (request) => request.method === 'thread/resume',
            ),
          ).toBe(true);
          expect(
            resumed.rpcRequests.some(
              (request) => request.method === 'thread/start',
            ),
          ).toBe(false);
          expect(
            await owner.send(started.runId, {
              message: 'Fresh connected input',
              localInputId: 'fresh-connected-input',
            }),
          ).toMatchObject({ ok: true });
          await vi.waitFor(() =>
            expect(
              resumed.rpcRequests.some(
                (request) => request.method === 'turn/start',
              ),
            ).toBe(true),
          );
          await resumed.finish(false);
          await vi.waitFor(() =>
            expect(owner.getPublic(started.runId)).toMatchObject({
              inputTurns: {
                last: {
                  state: 'completed',
                  inputIds: ['fresh-connected-input'],
                },
              },
            }),
          );
        },
      );
    },
  );

  it('resumes a Run on the current account when no usage can be read', async () => {
    await withCodexRunOwner(
      async ({ owner, action, firstInput, processes }) => {
        const started = await startDetachedCodex(owner);
        await firstInput;
        await owner.stop(started.runId);
        scenario.requireUnavailableQuotaProbe();
        expect(
          await action.execute(
            'execution.run.ensure',
            { runId: started.runId, resume: true },
            { surface: 'rpc', authority: 'present_user', requesterWorkAttributionV1: requesterAttribution },
          ),
        ).toMatchObject({ ok: true });
        expect(processes).toHaveLength(2);
        expect(processes[1].rpcRequests.find(({ method }) => method === 'account/login/start')?.params)
          .toMatchObject({ chatgptAccountId: 'test-account-first' });
        expect(scenario.commits).toEqual([]);
      },
    );
  });

  it.each(['execution.run.ensure', 'execution.run.ensure_or_start'] as const)(
    'preserves the closed startup auth reason through %s to the outer Action error',
    async (actionId) => {
      await withCodexRunOwner(
        async ({ owner, action, processes, firstInput }) => {
          const started = await startDetachedCodex(owner);
          await Promise.race([
            firstInput,
            owner.waitForTerminal(started.runId).then(() => {
              throw new Error(
                `Initial Codex startup failed: ${JSON.stringify(owner.get(started.runId)?.error)}`,
              );
            }),
          ]);
          await owner.stop(started.runId);
          // The Home/network fixture now supplies a credential without native
          // account identity; selection, materialization and Codex refusal stay real.
          scenario.records.set(
            'first',
            buildConnectedServiceCredentialRecord({
              now: 1,
              serviceId: 'openai-codex',
              profileId: 'first',
              kind: 'oauth',
              expiresAt: null,
              oauth: {
                accessToken: 'test-access-first',
                refreshToken: 'test-refresh-first',
                idToken: null,
                scope: null,
                tokenType: null,
                providerAccountId: null,
                providerEmail: null,
              },
            }),
          );
          expect(
            await action.execute(
              actionId,
              { runId: started.runId, resume: true },
              {
                surface:
                  actionId === 'execution.run.ensure_or_start' ? 'rpc' : 'cli',
                authority: 'present_user',
                requesterWorkAttributionV1: requesterAttribution,
              },
            ),
          ).toMatchObject({
            ok: false,
            errorCode: 'codex_refresh_free_auth_unsupported',
            details: { reason: 'provider_account_identity_unavailable' },
          });
        },
      );
    },
  );
  it.each(['captured', 'evidence-only'] as const)(
    'recovers %s capacity through real Run materialization, HTTP, shared policy and scheduler without changing pool or parent authority',
    async (source) => {
      const materialized = await scenario.materialize();
      const parentId = 'actual-parent-session';
      scenario.runtimeTargetRegistry.registerTarget({
        pid: 9898,
        sessionId: parentId,
        agentId: 'codex',
        connectedServicesBindingsRaw: materialized.connectedServicesBindings,
        connectedServiceSelectionsEnv: materialized.env,
      });
      const parent = scenario.runtimeTargetRegistry.getBySessionId(parentId);
      const classification = {
        ...scenario.classification(materialized),
        kind: 'capacity' as const,
        limitCategory: 'capacity' as const,
        quotaScope: 'provider' as const,
        providerLimitId: null,
        retryAfterMs: 10_000,
        ...(source === 'evidence-only'
          ? {
              profileId: null,
              groupId: null,
              groupGeneration: null,
              expectedCredentialRevision: null,
            }
          : {}),
      };
      const app = createDaemonControlApp({
        getChildren: () => [],
        machineId: 'fixture-machine',
        controlToken: 'master',
        stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => ({
          type: 'error',
          errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
          errorMessage: 'unused',
        }),
        requestShutdown() {},
        onHappySessionWebhook() {},
        verifyRunMaterializeToken: (token) => token === 'run-token',
        recoverConnectedServiceRuntimeFailureForExecutionRun:
          scenario.bridge.recoverRuntimeFailure,
      });
      try {
        const armed = scenario.nextRecoveryArmed();
        const response = app.inject({
          method: 'POST',
          url: '/connected-service-run/recover-runtime-failure',
          headers: { 'x-happier-daemon-token': 'run-token' },
          payload: {
            runId,
            runnerPid,
            activationId: materialized.activationId,
            nativeResumeId: 'provider-thread',
            interruptedOriginId: 'failed-turn',
            classification,
          },
        });
        const first = await Promise.race([
          armed.then(() => 'waiting'),
          response.then(() => 'terminal'),
        ]);
        expect(first).toBe('waiting');
        const key = connectedServiceRecoveryScopeKey({ kind: 'run', runId });
        expect(scenario.recoveryScheduler.read(key)).toMatchObject({
          nextRetryAtMs: 11_000,
          scope: { kind: 'run', runId },
        });
        scenario.setRecoveryClock(11_000);
        await scenario.recoveryScheduler.wake({
          sessionId: key,
          reason: 'timer',
        });
        expect((await response).json()).toEqual({
          status: 'continue',
          input: 'Continue where you left off',
          rematerialize: false,
        });
        expect(scenario.commits).toEqual([]);
        expect(scenario.runtimeTargetRegistry.getBySessionId(parentId)).toBe(
          parent,
        );
      } finally {
        scenario.runtimeTargetRegistry.unregisterPid(9898);
        await app.close();
      }
    },
  );
  it('retains native partial state across successive account quota rotations during recovery materialization', async () => {
    const first = await scenario.materialize();
    const nativeResumeId = '019fea40-8040-7d00-9b7e-9b8f3b5cfca8';
    const relativeRollout = join(
      'sessions',
      '2026',
      '09',
      '07',
      `rollout-2026-09-07T12-00-00-${nativeResumeId}.jsonl`,
    );
    const partialState =
      JSON.stringify({
        type: 'session_meta',
        payload: { id: nativeResumeId, cwd: scenario.root },
      }) + '\n';
    await mkdir(dirname(join(first.env.CODEX_HOME!, relativeRollout)), {
      recursive: true,
    });
    await writeFile(
      join(first.env.CODEX_HOME!, relativeRollout),
      partialState,
      'utf8',
    );
    const result = await scenario.bridge.recoverRuntimeFailure(
      {
        runId,
        runnerPid,
        activationId: first.activationId,
        nativeResumeId,
        interruptedOriginId: 'partially-completed-turn',
        classification: {
          ...scenario.classification(first),
          kind: 'usage_limit',
          limitCategory: 'usage_limit',
          quotaScope: 'account',
          providerLimitId: null,
          resetsAtMs: 60_000,
        },
      },
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      status: 'continue',
      rematerialize: true,
    });
    expect(scenario.commits).toEqual(['second']);
    const replaced = await scenario.bridge.materialize({
      activationId: randomUUID(),
      runId,
      runnerPid,
      agentId: 'codex',
      cwd: scenario.root,
      modelId,
      connectedServices: ConnectedServiceBindingsV2Schema.parse(
        first.connectedServicesBindings,
      ),
      recovery: { activationId: first.activationId, nativeResumeId },
    });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) throw new Error(replaced.errorMessage);
    expect(
      await readFile(join(replaced.env.CODEX_HOME!, relativeRollout), 'utf8'),
    ).toBe(partialState);
    expect(
      JSON.parse(
        await readFile(join(replaced.env.CODEX_HOME!, 'auth.json'), 'utf8'),
      ).tokens.account_id,
    ).toBe('test-account-second');
    const next = await scenario.bridge.recoverRuntimeFailure(
      {
        runId,
        runnerPid,
        activationId: replaced.activationId,
        nativeResumeId,
        interruptedOriginId: 'continuation-failed-turn',
        classification: {
          ...scenario.classification(replaced),
          kind: 'usage_limit',
          limitCategory: 'usage_limit',
          quotaScope: 'account',
          providerLimitId: null,
        },
      },
      new AbortController().signal,
    );
    expect(next).toMatchObject({ status: 'continue', rematerialize: true });
    expect(scenario.commits).toEqual(['second', 'third']);
    const rotated = await scenario.bridge.materialize({
      activationId: randomUUID(),
      runId,
      runnerPid,
      agentId: 'codex',
      cwd: scenario.root,
      modelId,
      connectedServices: ConnectedServiceBindingsV2Schema.parse(
        replaced.connectedServicesBindings,
      ),
      recovery: { activationId: replaced.activationId, nativeResumeId },
    });
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) throw new Error(rotated.errorMessage);
    expect(
      await readFile(join(rotated.env.CODEX_HOME!, relativeRollout), 'utf8'),
    ).toBe(partialState);
    expect(
      JSON.parse(await readFile(join(rotated.env.CODEX_HOME!, 'auth.json'), 'utf8'))
        .tokens.account_id,
    ).toBe('test-account-third');
    expect(
      await scenario.bridge.completeRuntimeTurn({
        runId,
        runnerPid,
        activationId: rotated.activationId,
      }),
    ).toEqual({ ok: true, accepted: true });
  });

  // The Codex turn-failure producer emits this host diagnostic for the upstream 400
  // model_not_found "not supported when using Codex with a ChatGPT account" refusal.
  // Its text is sanitized; the bounded model evidence travels in details.
  const modelRefusalDiagnostic = (materialization: Materialization) => {
    return {
      code: 'provider_model_not_found',
      severity: 'error',
      message: `The connected account cannot use model '${modelId}'. Choose another model.`,
      details: {
        v: 1,
        source: 'provider',
        runtimeAuthClassification: scenario.classification(materialization),
      },
    };
  };

  it('keeps a model-refused Run out of automatic account recovery', async () => {
    const first = await scenario.materialize();
    const nativeResumeId = '019fea40-8040-7d00-9b7e-9b8f3b5cfcb1';
    // Codex records the refused input in its thread before the model request.
    const relativeRollout = join('sessions', '2026', '10', '30', `rollout-2026-10-30T10-10-00-${nativeResumeId}.jsonl`);
    const refusedThread = JSON.stringify({ type: 'session_meta', payload: { id: nativeResumeId, cwd: scenario.root } }) + '\n';
    await mkdir(dirname(join(first.env.CODEX_HOME!, relativeRollout)), { recursive: true });
    await writeFile(join(first.env.CODEX_HOME!, relativeRollout), refusedThread, 'utf8');
    const result = await scenario.bridge.recoverRuntimeFailure(
      {
        runId,
        runnerPid,
        activationId: first.activationId,
        nativeResumeId,
        interruptedOriginId: 'model-refused-initial-input',
        diagnostic: modelRefusalDiagnostic(first),
      },
      new AbortController().signal,
    );
    // 2c32463248b9: model refusals require model recovery, not Account repair.
    expect(result).toMatchObject({ status: 'failed' });
    expect(scenario.commits).toEqual([]);
    expect(scenario.group().generation).toBe(7);
    expect(scenario.group().members.every((member) =>
      !member.state.modelUnavailableUntilMsByModelId?.[modelId],
    )).toBe(true);
    await scenario.release();
    const next = await scenario.materialize('model-refusal-next-run');
    expect(readConnectedServiceChildSelectionsFromEnv(next.env)?.get(serviceId))
      .toMatchObject({ kind: 'group', activeProfileId: 'first' });
    expect(scenario.commits).toEqual([]);
  });

  it('does not poison account eligibility when every alternative refuses the model', async () => {
    scenario.blockModelFor(['second', 'third']);
    const first = await scenario.materialize();
    const result = await scenario.bridge.recoverRuntimeFailure(
      {
        runId,
        runnerPid,
        activationId: first.activationId,
        nativeResumeId: '019fea40-8040-7d00-9b7e-9b8f3b5cfcb2',
        interruptedOriginId: 'model-refused-only-member',
        diagnostic: modelRefusalDiagnostic(first),
      },
      new AbortController().signal,
    );
    expect(result).toMatchObject({ status: 'failed' });
    expect(scenario.commits).toEqual([]);
    await scenario.release();
    // 2c32463248b9 keeps model eligibility separate from Account eligibility.
    const next = await scenario.materialize('model-refusal-exhausted-run');
    expect(readConnectedServiceChildSelectionsFromEnv(next.env)?.get(serviceId))
      .toMatchObject({ kind: 'group', activeProfileId: 'first' });
    expect(scenario.group().members.find((member) => isOwnedQualifiedConnectedAccountGroupMemberV4(member) && member.connectedAccountId === 'first')
      ?.state.modelUnavailableUntilMsByModelId?.[modelId]).toBeUndefined();
    expect(scenario.commits).toEqual([]);
  });

  it('resets the retained Run capacity streak only after an exact successful native turn', async () => {
    const materialized = await scenario.materialize();
    const request = {
      runId,
      runnerPid,
      activationId: materialized.activationId,
    };
    const key = connectedServiceRecoveryScopeKey({ kind: 'run', runId });
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'fixture-machine',
      controlToken: 'master',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'unused',
      }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      verifyRunMaterializeToken: (token) => token === 'scoped',
      completeConnectedServiceRuntimeTurnForExecutionRun:
        scenario.bridge.completeRuntimeTurn,
    });
    const complete = (payload = request, token = 'scoped') =>
      app.inject({
        method: 'POST',
        url: '/connected-service-run/runtime-turn-completed',
        headers: { 'x-happier-daemon-token': token },
        payload,
      });
    try {
      expect((await complete()).statusCode).toBe(200);
      const armed = scenario.nextRecoveryArmed();
      const recovery = scenario.bridge.recoverRuntimeFailure(
        {
          ...request,
          nativeResumeId: 'native-partial',
          interruptedOriginId: 'failed-turn',
          classification: {
            ...scenario.classification(materialized),
            kind: 'capacity',
            limitCategory: 'capacity',
            quotaScope: 'provider',
            providerLimitId: null,
            retryAfterMs: 10_000,
          },
        },
        new AbortController().signal,
      );
      expect(
        await Promise.race([
          armed.then(() => 'waiting'),
          recovery.then(() => 'terminal'),
        ]),
      ).toBe('waiting');
      scenario.setRecoveryClock(11_000);
      await scenario.recoveryScheduler.wake({
        sessionId: key,
        reason: 'timer',
      });
      expect(await recovery).toMatchObject({ status: 'continue' });
      expect(scenario.recoveryScheduler.read(key)).toMatchObject({
        capacityFailureCount: 1,
      });
      expect((await complete(request, 'master')).statusCode).toBe(401);
      expect(
        (
          await complete({
            ...request,
            activationId: '00000000-0000-4000-8000-000000000000',
          })
        ).json(),
      ).toEqual({ ok: true, accepted: false });
      expect(scenario.recoveryScheduler.read(key)).not.toBeNull();
      expect((await complete()).json()).toEqual({ ok: true, accepted: true });
      expect(scenario.recoveryScheduler.read(key)).toBeNull();
    } finally {
      await app.close();
    }
  });

  it.each(['launch material', 'credential revision', 'pool selection'] as const)(
    'settles a waiting Run after its %s changes',
    async (change) => {
      const materialized = await scenario.materialize();
      const registry = scenario.runtimeTargetRegistry;
      const material = { runtimeHome: '/run/agent', environment: { SELECTED: 'first' }, selectedMaterials: [] };
      const initial = registry.getRunTargetByRunKey(runId)!;
      const target = registry.replaceAgentLaunchMaterials(initial, material)!;
      const armed = scenario.nextRecoveryArmed();
      const recovery = scenario.bridge.recoverRuntimeFailure({
        runId, runnerPid, activationId: materialized.activationId,
        nativeResumeId: 'native-partial', interruptedOriginId: 'failed-turn',
        classification: {
          ...scenario.classification(materialized),
          kind: 'capacity', limitCategory: 'capacity', quotaScope: 'provider', providerLimitId: null, retryAfterMs: 10_000,
        },
      }, new AbortController().signal);
      expect(await Promise.race([armed.then(() => 'waiting'), recovery.then(() => 'terminal')])).toBe('waiting');
      if (change === 'launch material') {
        expect(registry.replaceAgentLaunchMaterials(target, { ...material, environment: { SELECTED: 'refreshed' } }))
          .not.toBeNull();
      } else if (change === 'credential revision') {
        expect(registry.adoptExactCredentialRevisionForRun({
          runKey: runId, target, serviceId, expectedCredentialRevision: revision, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
        })).not.toBeNull();
      } else {
        registry.registerRunTarget({
          runKey: runId, pid: runnerPid,
          connectedServiceSelectionsEnv: {
            ...target.connectedServiceSelectionsEnv,
            [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues(
              target.connectedServiceSelections.map(selection => selection.kind === 'group'
                ? { ...selection, activeProfileId: 'second', generation: selection.generation + 1 } : selection),
            )!,
          },
        });
      }
      expect(registry.getRunTargetByRunKey(runId)).not.toBe(target);
      scenario.setRecoveryClock(11_000);
      await scenario.recoveryScheduler.wake({ sessionId: connectedServiceRecoveryScopeKey({ kind: 'run', runId }), reason: 'timer' });
      expect(await recovery).toMatchObject(change === 'pool selection'
        ? { status: 'failed', reason: 'runtime_recovery_stale' }
        : { status: 'continue' });
    },
  );

  it('reports the typed protocol failure when the recovery group response is invalid', async () => {
    const materialized = await scenario.materialize();
    scenario.returnInvalidRecoveryGroup();

    expect(await scenario.bridge.recoverRuntimeFailure({
      runId, runnerPid, activationId: materialized.activationId,
      nativeResumeId: 'native-partial', interruptedOriginId: 'failed-turn',
      classification: {
        ...scenario.classification(materialized),
        kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account', providerLimitId: null, resetsAtMs: 20_000,
      },
    }, new AbortController().signal)).toEqual({ status: 'failed', reason: 'protocol_validation_failed' });
  });

  it.each([false, true])('returns the rejected account after a key refusal (earlier success arrives late: %s)', async lateSuccess => {
    const materialized = await scenario.materialize();
    const earlier = lateSuccess ? scenario.bridge.beginProviderRequest(runId) : undefined;
    if (lateSuccess) expect(earlier).toBeDefined();
    const report = scenario.bridge.beginProviderRequest(runId);
    expect(report).toBeDefined();
    scenario.setRecoveryContinuation('off');
    report?.record({
      ...scenario.classification(materialized),
      kind: 'auth_expired', limitCategory: 'auth_invalid', source: 'structured_provider_error',
    });
    earlier?.record(null);
    expect(await scenario.bridge.recoverRuntimeFailure({
      runId, runnerPid, activationId: materialized.activationId,
      nativeResumeId: 'provider-thread', interruptedOriginId: 'failed-turn',
      diagnostic: { code: 'pi_turn_failed', severity: 'error', message: 'Authentication failed' },
    }, new AbortController().signal)).toMatchObject({
      status: 'failed', reason: {
        code: 'provider_endpoint_unauthorized',
        connectedAccountTarget: { kind: 'account', account: { accountId: 'first' } },
      },
    });
  });

  it('uses the Run’s exact request-auth refusal at the exhausted pool reset', async () => {
    const materialized = await scenario.materialize();
    const resetAtMs = 20_000;
    scenario.exhaustPoolUntil(resetAtMs);
    await scenario.reportUsageLimit(resetAtMs, materialized);

    const armed = scenario.nextRecoveryArmed();
    const recovery = scenario.bridge.recoverRuntimeFailure({
      runId, runnerPid, activationId: materialized.activationId,
      nativeResumeId: 'provider-thread', interruptedOriginId: 'failed-turn',
      diagnostic: {
        code: 'opencode_session_retry', severity: 'error',
        message: 'You have hit your ChatGPT usage limit (plus plan).',
        details: { failureCause: { phase: 'turn', failureReason: 'usage_limit' } },
      },
    }, new AbortController().signal);
    expect(await Promise.race([armed.then(() => 'waiting'), recovery.then(() => 'terminal')])).toBe('waiting');
    const key = connectedServiceRecoveryScopeKey({ kind: 'run', runId });
    expect(scenario.recoveryScheduler.read(key)).toMatchObject({ nextRetryAtMs: resetAtMs, scope: { kind: 'run', runId } });
    expect(scenario.parentApplications()).toBe(0);
    scenario.setRecoveryClock(resetAtMs);
    await scenario.recoveryScheduler.wake({ sessionId: key, reason: 'timer' });
    expect(await recovery).toMatchObject({ status: 'continue', rematerialize: true });
    expect(scenario.commits).toEqual([]);
  });

  it.each([true, false])('goes on when the pool’s next account was refused inside the same request (own account named: %s)', async (named) => {
    const materialized = await scenario.materialize();
    scenario.advanceGroupGeneration('second');
    await scenario.reportUsageLimit(20_000, materialized,
      { profileId: 'second', groupGeneration: scenario.group().generation });

    expect(await scenario.bridge.recoverRuntimeFailure({
      runId, runnerPid, activationId: materialized.activationId,
      nativeResumeId: 'provider-thread', interruptedOriginId: 'failed-turn',
      diagnostic: {
        code: 'pi_turn_failed', severity: 'error', message: 'The usage limit has been reached',
        details: {
          failureCause: { phase: 'turn', failureReason: 'usage_limit' },
          ...(named ? { runtimeAuthClassification: {
            ...scenario.classification(materialized),
            kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account', providerLimitId: null,
          } } : {}),
        },
      },
    }, new AbortController().signal)).toMatchObject({ status: 'continue', rematerialize: true });
    expect(scenario.commits).toEqual([]);
  });

  it('waits at exhausted pool reset and cancels only the exact Run recovery', async () => {
    const materialized = await scenario.materialize();
    scenario.exhaustPoolUntil(20_000);
    const classification = {
      ...scenario.classification(materialized),
      kind: 'usage_limit' as const,
      limitCategory: 'usage_limit' as const,
      quotaScope: 'account' as const,
      providerLimitId: null,
      resetsAtMs: 20_000,
    };
    const request = {
      runId,
      runnerPid,
      activationId: materialized.activationId,
      nativeResumeId: 'provider-thread',
      interruptedOriginId: 'turn',
      classification,
    };
    const controller = new AbortController();
    const armed = scenario.nextRecoveryArmed();
    const recovery = scenario.bridge.recoverRuntimeFailure(
      request,
      controller.signal,
    );
    const stage = await Promise.race([
      armed.then(() => 'waiting'),
      recovery.then(() => 'terminal'),
    ]);
    expect(stage).toBe('waiting');
    const key = connectedServiceRecoveryScopeKey({ kind: 'run', runId });
    expect(scenario.recoveryScheduler.read(key)).toMatchObject({
      nextRetryAtMs: 20_000,
    });
    scenario.setRecoveryClock(19_999);
    await scenario.recoveryScheduler.wake({ sessionId: key, reason: 'timer' });
    expect(scenario.recoveryScheduler.read(key)?.status).toBe('waiting');
    scenario.setRecoveryClock(20_000);
    await scenario.recoveryScheduler.wake({ sessionId: key, reason: 'timer' });
    expect(await recovery).toMatchObject({
      status: 'continue',
      rematerialize: true,
    });
    expect(scenario.commits).toEqual([]);
    const cancellationArmed = scenario.nextRecoveryArmed();
    const cancellation = scenario.bridge.recoverRuntimeFailure(
      {
        ...request,
        interruptedOriginId: 'cancelled-turn',
        classification: {
          ...classification,
          kind: 'capacity',
          limitCategory: 'capacity',
          quotaScope: 'provider',
          resetsAtMs: null,
        },
      },
      controller.signal,
    );
    await cancellationArmed;
    controller.abort();
    expect(await cancellation).toMatchObject({ status: 'failed' });
    expect(scenario.group().generation).toBe(7);
  });

  it('preserves the typed materialization refusal through real daemon HTTP and the control client', async () => {
    scenario.revokeRunner();
    const responses: Array<{ path: string; status: number }> = [];
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'fixture-machine',
      controlToken: 'refusal-control',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'unused',
      }),
      requestShutdown() {},
      onHappySessionWebhook() {},
      verifyRunMaterializeToken: (token) =>
        token === deriveConnectedServiceRunMaterializeToken('refusal-control'),
      materializeConnectedServicesForExecutionRun: scenario.bridge.materialize,
      releaseConnectedServicesForExecutionRun: scenario.bridge.release,
    });
    app.addHook('onResponse', async (request, reply) => {
      responses.push({
        path: request.routeOptions.url ?? request.url,
        status: reply.statusCode,
      });
    });
    vi.stubEnv('HAPPIER_HOME_DIR', scenario.root);
    reloadConfiguration();
    try {
      const address = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
      writeDaemonState({
        pid: process.pid,
        httpPort: Number(address.port),
        controlToken: 'refusal-control',
        startedAt: 1,
        startedWithCliVersion: '0.3.0',
      });
      const result = await requestExecutionRunConnectedServicesMaterialization({
        runId,
        runnerPid,
        agentId: 'codex',
        cwd: scenario.root,
        connectedServices: {
          v: 2,
          bindingsByServiceId: {
            [serviceId]: {
              source: 'connected',
              selection: 'group',
              groupId: 'pool',
            },
          },
        },
      });
      expect(result).toMatchObject({
        ok: false,
        errorCode: 'connected_service_run_materialization_blocked',
        errorMessage:
          'Execution-run connected services runner identity is not current',
      });
      expect(responses).toEqual([
        { path: '/connected-service-run/materialize', status: 403 },
        { path: '/connected-service-run/release', status: 200 },
      ]);
      expect(
        scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId),
      ).toBeNull();
    } finally {
      await app.close();
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  });

  it('cancels credential materialization through the real Run runtime and daemon HTTP lifetime', async () => {
    const cancelledRunId = 'cancel-materializing-run';
    let materializationSettled!: () => void;
    const settled = new Promise<void>((resolve) => {
      materializationSettled = resolve;
    });
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'fixture-machine',
      controlToken: 'cancel-control',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'unused',
      }),
      requestShutdown() {},
      onHappySessionWebhook() {},
      verifyRunMaterializeToken: (token) =>
        token === deriveConnectedServiceRunMaterializeToken('cancel-control'),
      materializeConnectedServicesForExecutionRun: async (...args) => {
        try {
          return await scenario.bridge.materialize(...args);
        } finally {
          materializationSettled();
        }
      },
      releaseConnectedServicesForExecutionRun: scenario.bridge.release,
    });
    const held = scenario.holdCredentialRead();
    let host: ReturnType<typeof createExecutionRunRuntime> | undefined;
    let resolving: Promise<unknown> | undefined;
    vi.stubEnv('HAPPIER_HOME_DIR', scenario.root);
    reloadConfiguration();
    try {
      const address = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
      writeDaemonState({
        pid: process.pid,
        httpPort: Number(address.port),
        controlToken: 'cancel-control',
        startedAt: 1,
        startedWithCliVersion: '0.3.0',
      });
      host = createExecutionRunRuntime({
        launchAuthority: 'installed_account',
        cwd: scenario.root,
        runId: cancelledRunId,
        scope: 'session_owned',
        backendId: 'codex',
        engineRegistry: await resolveCliEngineRegistry({
          backendId: 'codex',
          happyHomeDir: scenario.root,
        }),
        happyHomeDir: scenario.root,
        permissionMode: 'read_only',
        modelId,
        connectedServices: {
          v: 2,
          bindingsByServiceId: {
            [serviceId]: {
              source: 'connected',
              selection: 'group',
              groupId: 'pool',
            },
          },
        },
        start: {
          intent: 'delegate',
          runClass: 'long_lived',
          retentionPolicy: 'resumable',
          ioMode: 'streaming',
        },
      });
      resolving = host.readResumeSupport().catch((error) => error);
      const credentialSignal = await held.entered;
      await host.dispose();
      // Crossing the event loop lets the real HTTP disconnect reach Fastify.
      await vi.waitFor(() => expect(credentialSignal?.aborted).toBe(true));
      held.resume();
      await resolving;
      await settled;
      expect(
        scenario.runtimeTargetRegistry.getRunTargetByRunKey(cancelledRunId),
      ).toBeNull();
      const root = resolveConnectedServiceMaterializedRootDir({
        baseDir: scenario.baseDir,
        agentId: 'codex',
        materializationKey: cancelledRunId,
      });
      await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      held.resume();
      await resolving;
      await host?.dispose();
      await app.close();
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  });

  it('releases a returned activation when its materialization signal is cancelled', async () => {
    const controller = new AbortController();
    const result = await scenario.bridge.materialize(
      {
        activationId: randomUUID(),
        runId,
        runnerPid,
        agentId: 'codex',
        cwd: scenario.root,
        modelId,
        connectedServices: {
          v: 2,
          bindingsByServiceId: {
            [serviceId]: {
              source: 'connected',
              selection: 'group',
              groupId: 'pool',
            },
          },
        },
      },
      controller.signal,
    );
    expect(result.ok).toBe(true);
    expect(
      scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId),
    ).not.toBeNull();
    controller.abort();
    await vi.waitFor(() =>
      expect(
        scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId),
      ).toBeNull(),
    );
    const root = resolveConnectedServiceMaterializedRootDir({
      baseDir: scenario.baseDir,
      agentId: 'codex',
      materializationKey: runId,
    });
    await vi.waitFor(async () => {
      await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  it('does not let queued cancellation retire a replacement activation', async () => {
    const controller = new AbortController();
    const request = {
      runId,
      runnerPid,
      agentId: 'codex',
      cwd: scenario.root,
      modelId,
      connectedServices: ConnectedServiceBindingsV2Schema.parse({
        v: 2,
        bindingsByServiceId: {
          [serviceId]: {
            source: 'connected',
            selection: 'group',
            groupId: 'pool',
          },
        },
      }),
    };
    const first = await scenario.bridge.materialize(
      { ...request, activationId: randomUUID() },
      controller.signal,
    );
    expect(first.ok).toBe(true);
    // The replacement holds the incumbent mutation owner ahead of the old
    // request's cancellation. That cancellation must not unregister its successor.
    const replacing = scenario.bridge.materialize({
      ...request,
      activationId: randomUUID(),
    });
    controller.abort();
    const replacement = await replacing;
    expect(replacement.ok).toBe(true);
    if (!replacement.ok) throw new Error(replacement.errorMessage);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(
      scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId),
    ).not.toBeNull();
    expect(
      await scenario.bridge.release({
        runId,
        runnerPid,
        activationId: replacement.activationId,
      }),
    ).toEqual({ ok: true, released: true });
  });

  it.each(['bridge return', 'response delivery', 'server finish'] as const)(
    'releases exact materialization cancelled during %s',
    async (phase) => {
      const cancelledRunId = `late-cancel-${phase.replace(' ', '-')}`;
      let notifyBoundary!: () => void;
      const boundary = new Promise<void>((resolve) => {
        notifyBoundary = resolve;
      });
      let resumeResponse!: () => void;
      const responseGate = new Promise<void>((resolve) => {
        resumeResponse = resolve;
      });
      let admitted: Materialization | undefined;
      const app = createDaemonControlApp({
        getChildren: () => [],
        machineId: 'fixture-machine',
        controlToken: 'cancel-control',
        stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => ({
          type: 'error',
          errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
          errorMessage: 'unused',
        }),
        requestShutdown() {},
        onHappySessionWebhook() {},
        verifyRunMaterializeToken: (token) =>
          token === deriveConnectedServiceRunMaterializeToken('cancel-control'),
        materializeConnectedServicesForExecutionRun: async (...args) => {
          const result = await scenario.bridge.materialize(...args);
          if (result.ok) {
            admitted = result;
            if (phase === 'bridge return') {
              notifyBoundary();
              await responseGate;
            }
          }
          return result;
        },
        releaseConnectedServicesForExecutionRun: scenario.bridge.release,
      });
      app.addHook('onSend', async (request, reply, payload) => {
        if (
          phase === 'server finish' &&
          request.url.includes('materialize') &&
          reply.statusCode === 200
        ) {
          reply.raw.once('finish', () => {
            cancellation = host?.dispose();
            notifyBoundary();
          });
        }
        if (
          phase === 'response delivery' &&
          request.url.includes('materialize') &&
          reply.statusCode === 200
        ) {
          notifyBoundary();
          await responseGate;
        }
        return payload;
      });
      let host: ReturnType<typeof createExecutionRunRuntime> | undefined;
      let cancellation: Promise<void> | undefined;
      let resolving: Promise<unknown> | undefined;
      vi.stubEnv('HAPPIER_HOME_DIR', scenario.root);
      reloadConfiguration();
      try {
        const address = new URL(
          await app.listen({ host: '127.0.0.1', port: 0 }),
        );
        writeDaemonState({
          pid: process.pid,
          httpPort: Number(address.port),
          controlToken: 'cancel-control',
          startedAt: 1,
          startedWithCliVersion: '0.3.0',
        });
        host = createExecutionRunRuntime({
          launchAuthority: 'installed_account',
          cwd: scenario.root,
          runId: cancelledRunId,
          scope: 'session_owned',
          backendId: 'codex',
          engineRegistry: await resolveCliEngineRegistry({
            backendId: 'codex',
            happyHomeDir: scenario.root,
          }),
          happyHomeDir: scenario.root,
          permissionMode: 'read_only',
          modelId,
          connectedServices: {
            v: 2,
            bindingsByServiceId: {
              [serviceId]: {
                source: 'connected',
                selection: 'group',
                groupId: 'pool',
              },
            },
          },
          start: {
            intent: 'delegate',
            runClass: 'long_lived',
            retentionPolicy: 'resumable',
            ioMode: 'streaming',
          },
        });
        resolving = host.readResumeSupport().catch((error) => error);
        await boundary;
        expect(admitted?.ok).toBe(true);
        if (phase !== 'server finish')
          expect(
            scenario.runtimeTargetRegistry.getRunTargetByRunKey(cancelledRunId),
          ).not.toBeNull();
        await cancellation;
        await host.dispose();
        await resolving;
        resumeResponse();
        await vi.waitFor(() =>
          expect(
            scenario.runtimeTargetRegistry.getRunTargetByRunKey(cancelledRunId),
          ).toBeNull(),
        );
        const root = resolveConnectedServiceMaterializedRootDir({
          baseDir: scenario.baseDir,
          agentId: 'codex',
          materializationKey: cancelledRunId,
        });
        await vi.waitFor(async () => {
          await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' });
        });
      } finally {
        resumeResponse();
        await resolving;
        await host?.dispose();
        if (admitted)
          await scenario.bridge.release({
            runId: cancelledRunId,
            runnerPid: process.pid,
            activationId: admitted.activationId,
          });
        await app.close();
        vi.unstubAllEnvs();
        reloadConfiguration();
      }
    },
  );

  it('retains delivered materialization until exact caller release', async () => {
    let admitted: Materialization | undefined;
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'fixture-machine',
      controlToken: 'master',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'unused',
      }),
      requestShutdown() {},
      onHappySessionWebhook() {},
      verifyRunMaterializeToken: (token) => token === 'run-token',
      materializeConnectedServicesForExecutionRun: async (...args) => {
        const result = await scenario.bridge.materialize(...args);
        if (result.ok) admitted = result;
        return result;
      },
      releaseConnectedServicesForExecutionRun: scenario.bridge.release,
    });
    const controller = new AbortController();
    try {
      const address = await app.listen({ host: '127.0.0.1', port: 0 });
      const response = await fetch(
        `${address}/connected-service-run/materialize`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-happier-daemon-token': 'run-token',
          },
          signal: controller.signal,
          body: JSON.stringify({
            activationId: randomUUID(),
            runId,
            runnerPid,
            agentId: 'codex',
            cwd: scenario.root,
            modelId,
            connectedServices: {
              v: 2,
              bindingsByServiceId: {
                [serviceId]: {
                  source: 'connected',
                  selection: 'group',
                  groupId: 'pool',
                },
              },
            },
          }),
        },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        ok: true,
        result: { activationId: admitted?.activationId },
      });
      const target = scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId);
      expect(target).not.toBeNull();
      controller.abort();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId)).toBe(
        target,
      );
      expect(
        await scenario.bridge.release({
          runId,
          runnerPid,
          activationId: '00000000-0000-4000-8000-000000000000',
        }),
      ).toEqual({ ok: true, released: false });
      expect(scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId)).toBe(
        target,
      );
      expect(
        await scenario.bridge.release({
          runId,
          runnerPid,
          activationId: admitted!.activationId,
        }),
      ).toEqual({ ok: true, released: true });
      expect(
        scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId),
      ).toBeNull();
    } finally {
      await app.close();
    }
  });

  it.each(['activated', 'declaration'] as const)(
    'opens connected detached Codex from %s engine composition with materialized native auth',
    async (catalogBasis) => {
      const materialization = await scenario.materialize();
      const processBoundary = await createCodexProcessBoundary(scenario.prepareAgentNativeLaunch, false);
      const unsupportedAuthDiagnostics: unknown[] = [];
      const captureDiagnostic = (...args: readonly unknown[]) => {
        for (const value of args) {
          if (
            value &&
            typeof value === 'object' &&
            Reflect.get(value, 'errorCode') ===
              'codex_refresh_free_auth_unsupported'
          ) {
            unsupportedAuthDiagnostics.push(value);
          }
        }
      };
      const createServices =
        scenario.runtimeRegistry.createAgentInvocationServices;
      if (!createServices)
        throw new Error('Admitted Codex invocation services unavailable');
      const runtimeRegistry = {
        ...scenario.runtimeRegistry,
        // Keep the actual host services and native composition; replace only the
        // external Agent process/JSON-RPC transport with synthetic credentials.
        createAgentInvocationServices: async (
          input: Parameters<typeof createServices>[0],
        ) => {
          const services = await createServices.call(
            scenario.runtimeRegistry,
            input,
          );
          return {
            ...services,
            exec: processBoundary.exec,
            logger: {
              ...services.logger,
              debug: captureDiagnostic,
              warn: captureDiagnostic,
            },
          };
        },
      };
      const contribution = scenario.engine.agent;
      if (!contribution.richDefinition || !contribution.identity)
        throw new Error('Codex declaration unavailable');
      const declarations = createResolvedContributionRegistry({
        agents: [
          projectManifestAgentContribution({
            definition: contribution.richDefinition.definition,
            pluginId: contribution.identity.pluginId,
            provenance: contribution.provenance,
            source: contribution.source,
            ...(contribution.hostAccess
              ? { hostAccess: contribution.hostAccess }
              : {}),
          }),
        ],
      });
      const engine =
        catalogBasis === 'activated'
          ? await resolveBackendEngineAdapterResolution('codex', {
              runtimeRegistry,
            })
          : await resolveEngineAdapterResolutionFromRegistry({
              backendId: 'codex',
              contributions: declarations,
              runtimeRegistry,
            });
      if (!engine) throw new Error('Admitted Codex engine unavailable');
      const host = engine.engineAdapter.runtimeCore.createExecutionRunBackend({
        cwd: scenario.root,
        scope: 'detached',
        backendId: 'codex',
        runId,
        controllerOccurrenceId: 'connected-controller',
        callId: 'connected-call',
        sidechainId: 'connected-sidechain',
        machineId: 'fixture-machine',
        permissionMode: 'read_only',
        modelId,
        isolation: { env: materialization.env },
        connectedServiceRuntimeAuthRefresh: (request) =>
          scenario.bridge.refreshRuntimeAuth({
            ...request,
            runId,
            runnerPid,
            activationId: materialization.activationId,
            selection: ConnectedServiceRuntimeAuthRefreshSelectionSchema.parse(
              request.selection,
            ),
          }),
        configuration: {
          mode: { value: null, updatedAtMs: 0 },
          model: { value: modelId, updatedAtMs: 0 },
          permissionIntent: { value: 'read-only', updatedAtMs: 0 },
          options: {},
        },
        start: {
          intent: 'delegate',
          runClass: 'bounded',
          retentionPolicy: 'ephemeral',
          ioMode: 'streaming',
        },
      });
      try {
        await host.provisionRuntime({
          initialPrompt: 'synthetic connected input',
        });
        expect(unsupportedAuthDiagnostics).toEqual([]);
        const login = processBoundary.rpcRequests.find(
          (request) => request.method === 'account/login/start',
        );
        expect(login?.params).toMatchObject({
          type: 'chatgptAuthTokens',
          accessToken: 'test-access-first',
          chatgptAccountId: 'test-account-first',
        });
        expect(
          processBoundary.rpcRequests.some(
            (request) => request.method === 'thread/start',
          ),
        ).toBe(true);
        await processBoundary.finish(false);
        await host.waitForTurnCompletion?.();
      } finally {
        await host.dispose();
      }
    },
  );

  it.each(['capacity', 'quota with free account', 'quota with exhausted pool'] as const)(
    'binds retained Run creation to daemon recovery without replay (%s)', async (failureKind) => {
    const composedRunId = 'composed-create-recovery';
    const checkpointId = '019fea40-8040-7d00-9b7e-9b8f3b5cfca9';
    const opened: AgentSessionOpenRequest[] = [];
    const log = vi.spyOn(logger, 'infoFile');
    const prompts: string[] = [];
    let failProviderTurn: (() => void) | undefined;
    type NativeEvent = AgentSessionRuntimeEvent extends infer Event
      ? Event extends AgentSessionRuntimeEvent
        ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'>
        : never
      : never;
    // Only the external native Agent is replaced. Registry selection, Run creation,
    // native host lifecycle, HTTP auth, classification and recovery all remain real.
    const nativeRuntime: AgentRuntime = {
      sessions: {
        async open(request, context) {
          expect(context.services.sessions.current).toBeNull();
          expect(context.services.availability('sessions').status).toBe(
            'unavailable',
          );
          await expect(async () =>
            context.services.sessions.get('unrelated-session'),
          ).rejects.toMatchObject({ code: PLUGIN_SERVICE_UNAVAILABLE_CODE });
          expect(context.session.services.auth).toBeDefined();
          await expect(
            context.session.services.auth!.services.refreshRuntimeAuth({
              serviceId: 'openai-codex',
            }),
          ).resolves.toMatchObject({
            status: 'unavailable',
            reason: 'runtime_auth_selection_unavailable',
          });
          opened.push(request);
          let sequence = 0;
          let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
          const publish = (event: NativeEvent) =>
            listener?.({
              ...event,
              sequence: ++sequence,
              sessionId: request.sessionId,
              emittedAtMs: 1000,
            } as AgentSessionRuntimeEvent);
          return {
            watch(handler) {
              listener = handler;
              publish({
                kind: 'provider-session-id',
                providerSessionId: checkpointId,
              });
              return {
                dispose() {
                  listener = undefined;
                },
              };
            },
            async send(input) {
              prompts.push(input.input.text);
              const turnId = input.delivery.turnId;
              publish({
                kind: 'input-accepted',
                inputIds: input.inputIds,
                delivery: input.delivery,
              });
              publish({ kind: 'turn-start', turnId, startedBy: 'host' });
              if (input.input.text !== 'Continue where you left off') {
                if (request.kind === 'create' && failureKind !== 'capacity') {
                  // The provider records resumable partial work in the home this activation received.
                  const home = request.launchEnvironment?.values.CODEX_HOME;
                  if (!home) throw new Error('The provider did not receive its materialized Codex home');
                  const rollout = join(home, 'sessions', '2026', '09', '07',
                    `rollout-2026-09-07T12-00-00-${checkpointId}.jsonl`);
                  await mkdir(dirname(rollout), { recursive: true });
                  await writeFile(rollout, JSON.stringify({
                    type: 'session_meta', payload: { id: checkpointId, cwd: scenario.root },
                  }) + '\n', 'utf8');
                }
                publish({
                  kind: 'message-delta',
                  turnId,
                  channel: 'assistant',
                  text: 'partial work already committed',
                });
                failProviderTurn = () => {
                  const quotaFailure = createCodexAppServerTurnFailure({
                    value: { turn: { error: {
                      codexErrorInfo: 'UsageLimitExceeded',
                      message: "You've hit your usage limit. Try again at 5:00 PM.",
                      retryAfterMs: 60_000,
                    } } },
                    authContext: { profileId: 'first', groupId: 'pool' },
                  });
                  const runtimeAuthClassification: unknown = Reflect.get(quotaFailure, 'runtimeAuthClassification') ?? null;
                  publish({
                    kind: 'turn-failed',
                    turnId,
                    diagnostic: failureKind === 'capacity' ? {
                      code: 'server_overloaded',
                      message: 'Service temporarily overloaded',
                      severity: 'error',
                    } : {
                      code: 'usage_limit',
                      message: quotaFailure.message,
                      severity: 'error',
                      details: normalizeStrictJsonValue({
                        runtimeAuthClassification,
                      }),
                    },
                  });
                };
              } else {
                publish({
                  kind: 'message-delta',
                  turnId,
                  channel: 'assistant',
                  text: 'continued partial work',
                });
                publish({ kind: 'turn-complete', turnId });
              }
              return { status: 'admitted' as const };
            },
            async cancel({ turnId }) {
              publish({ kind: 'turn-cancelled', turnId, cause: 'user' });
              return { status: 'requested' as const, turnId };
            },
            async updateConfiguration() {
              return { status: 'applied' as const, changed: [] };
            },
            async compact() {
              return { status: 'admitted' as const };
            },
            async dispose() {},
          };
        },
      },
    };
    const sourceCustody = scenario.runtimeRegistry.readPluginSourceCustody?.(
      'happier.agent.codex',
    );
    if (!sourceCustody)
      throw new Error('Admitted Codex source custody unavailable');
    const sourceLease =
      scenario.runtimeRegistry.agentRuntimesByAgentId.get('codex');
    if (!sourceLease || !scenario.runtimeRegistry.createAgentInvocationServices)
      throw new Error('Admitted Codex service factory unavailable');
    let preparedSessionId: string | null = null;
    const registry = await resolveCliEngineRegistry({
      backendId: 'codex',
      happyHomeDir: scenario.root,
      requireRunnerAgentSessionRuntimeSource: true,
      runnerAgentSessionRuntimeSource: {
        agentContribution: scenario.engine.agent,
        identity: {
          pluginId: 'happier.agent.codex',
          pluginVersion: '1.0.0',
          agentId: 'codex',
          backendId: 'codex',
          occurrenceId: sourceLease.occurrenceId,
          sourceCustody,
          isCurrent: sourceLease.isCurrent,
        },
        prepareForSession: async ({ sessionId }) => {
          preparedSessionId = sessionId;
        },
        createRuntime: async () => {
          if (preparedSessionId !== 'actual-parent-session')
            throw new Error('Native source has not claimed its parent Session');
          return nativeRuntime;
        },
        createInvocationServices:
          scenario.runtimeRegistry.createAgentInvocationServices.bind(
            scenario.runtimeRegistry,
          ),
        authorizeNewTurn: async () => ({ status: 'admitted' as const }),
      },
    });
    const parentHost = createParentSessionInteractionHost('actual-parent-session', scenario.root);
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'fixture-machine',
      controlToken: 'composed-control',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'unused',
      }),
      requestShutdown() {},
      onHappySessionWebhook() {},
      verifyRunMaterializeToken: (token) =>
        token === deriveConnectedServiceRunMaterializeToken('composed-control'),
      materializeConnectedServicesForExecutionRun: scenario.bridge.materialize,
      recoverConnectedServiceRuntimeFailureForExecutionRun:
        scenario.bridge.recoverRuntimeFailure,
      completeConnectedServiceRuntimeTurnForExecutionRun:
        scenario.bridge.completeRuntimeTurn,
      releaseConnectedServicesForExecutionRun: scenario.bridge.release,
    });
    let host: ReturnType<typeof createExecutionRunRuntime> | undefined;
    vi.stubEnv('HAPPIER_HOME_DIR', scenario.root);
    reloadConfiguration();
    try {
      const address = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
      writeDaemonState({
        pid: process.pid,
        httpPort: Number(address.port),
        controlToken: 'composed-control',
        startedAt: 1,
        startedWithCliVersion: '0.3.0',
      });
      host = createExecutionRunRuntime({
        launchAuthority: 'installed_account',
        cwd: scenario.root,
        runId: composedRunId,
        scope: 'session_owned',
        backendId: 'codex',
        engineRegistry: registry,
        happyHomeDir: scenario.root,
        controllerOccurrenceId: 'composed-controller',
        callId: 'composed-call',
        sidechainId: 'composed-sidechain',
        permissionMode: 'read_only',
        modelId,
        connectedServices: {
          v: 2,
          bindingsByServiceId: {
            [serviceId]: {
              source: 'connected',
              selection: 'group',
              groupId: 'pool',
            },
          },
        },
        start: {
          intent: 'delegate',
          runClass: 'long_lived',
          retentionPolicy: 'resumable',
          ioMode: 'streaming',
        },
        sessionInteractionHost: parentHost,
      });
      const messages: string[] = [];
      host.subscribeMessages((message) => {
        if (message.type === 'model-output' && message.textDelta)
          messages.push(message.textDelta);
      });
      const { runtimeId } = await host.provisionRuntime();
      await host.deliverInput(runtimeId, { text: 'original charged work' });
      const waiting = scenario.nextRecoveryArmed();
      const completion = host.waitForTurnCompletion!();
      if (failureKind === 'quota with exhausted pool') scenario.exhaustPoolUntil(61_000);
      failProviderTurn!();
      const disposition = await Promise.race([
        waiting.then(() => 'waiting'),
        completion.then(() => 'completed', () => 'failed'),
      ]);
      const key = connectedServiceRecoveryScopeKey({
        kind: 'run',
        runId: composedRunId,
      });
      if (failureKind === 'quota with free account') {
        expect(disposition).toBe('completed');
        expect(opened).toHaveLength(2);
        expect(opened[1]).toMatchObject({
          kind: 'resume',
          providerSessionId: checkpointId,
          configuration: opened[0]?.configuration,
        });
        expect(prompts).toEqual(['original charged work', 'Continue where you left off']);
        expect(messages.join('')).toContain('partial work already committed');
        expect(messages.join('')).toContain('continued partial work');
        expect(scenario.commits).toEqual(['second']);
        expect(log.mock.calls.filter(([message]) => message === '[Execution Run] Reopened after account quota')).toEqual([
          ['[Execution Run] Reopened after account quota', expect.objectContaining({
            runId: composedRunId, fromProfileId: 'first', toProfileId: 'second', reason: 'usage_limit',
          })],
        ]);
        expect(scenario.recoveryScheduler.read(key)).toBeNull();
        return;
      }
      expect(disposition).toBe('waiting');
      expect(opened.map((request) => request.kind)).toEqual(['create']);
      expect(prompts).toEqual(['original charged work']);
      const scheduled = scenario.recoveryScheduler.read(key);
      expect(scheduled).toMatchObject({
        scope: { kind: 'run', runId: composedRunId },
        status: 'waiting',
      });
      expect(scheduled?.nextRetryAtMs).toBeGreaterThan(1000);
      if (failureKind === 'quota with exhausted pool') {
        expect(scenario.commits).toEqual([]);
        return;
      }
      if (scheduled?.nextRetryAtMs == null)
        throw new Error('Run recovery did not schedule a retry');
      scenario.setRecoveryClock(scheduled.nextRetryAtMs);
      await scenario.recoveryScheduler.wake({
        sessionId: key,
        reason: 'timer',
      });
      await completion;
      expect(opened).toHaveLength(2);
      expect(opened[1]).toMatchObject({
        kind: 'resume',
        providerSessionId: checkpointId,
      });
      expect(prompts).toEqual([
        'original charged work',
        'Continue where you left off',
      ]);
      expect(messages.join('')).toContain('partial work already committed');
      expect(messages.join('')).toContain('continued partial work');
      expect(scenario.group().activeConnectedAccountId).toBe('first');
      expect(scenario.commits).toEqual([]);
      expect(scenario.recoveryScheduler.read(key)).toBeNull();

      await host.deliverInput(runtimeId, { text: 'unrelated charged work' });
      const waitingAgain = scenario.nextRecoveryArmed();
      const completionAgain = host.waitForTurnCompletion!();
      failProviderTurn!();
      expect(
        await Promise.race([
          waitingAgain.then(() => 'waiting'),
          completionAgain.then(
            () => 'completed',
            () => 'failed',
          ),
        ]),
      ).toBe('waiting');
      const scheduledAgain = scenario.recoveryScheduler.read(key);
      expect(scheduledAgain).toMatchObject({
        capacityFailureCount: 1,
        status: 'waiting',
      });
      if (scheduledAgain?.nextRetryAtMs == null)
        throw new Error('Second Run recovery did not schedule a retry');
      expect(scheduledAgain.nextRetryAtMs - scheduled.nextRetryAtMs).toBe(
        scheduled.nextRetryAtMs - 1000,
      );
      scenario.setRecoveryClock(scheduledAgain.nextRetryAtMs);
      await scenario.recoveryScheduler.wake({
        sessionId: key,
        reason: 'timer',
      });
      await completionAgain;
      expect(prompts).toEqual([
        'original charged work',
        'Continue where you left off',
        'unrelated charged work',
        'Continue where you left off',
      ]);
      expect(scenario.recoveryScheduler.read(key)).toBeNull();
    } finally {
      log.mockRestore();
      await host?.dispose();
      await app.close();
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  });
  it('applies ordinary account recovery when automatic continuation is off', async () => {
    const materialized = await scenario.materialize();
    scenario.setRecoveryContinuation('off');
    const result = await scenario.bridge.recoverRuntimeFailure(
      {
        runId,
        runnerPid,
        activationId: materialized.activationId,
        nativeResumeId: 'provider-thread',
        interruptedOriginId: 'failed-turn',
        classification: {
          ...scenario.classification(materialized),
          kind: 'usage_limit',
          limitCategory: 'usage_limit',
          quotaScope: 'account',
          providerLimitId: null,
        },
      },
      new AbortController().signal,
    );
    expect(result).toEqual({
      status: 'failed',
      reason: 'continuation_disabled',
    });
    expect(scenario.commits).toEqual(['second']);
  });

  it.each(['capacity', 'exhausted'] as const)(
    'arms ordinary %s policy without parking an off-mode failed Run until reset',
    async (failureKind) => {
      const materialized = await scenario.materialize();
      scenario.setRecoveryContinuation('off');
      if (failureKind === 'exhausted') scenario.exhaustPoolUntil(20_000);
      const app = createDaemonControlApp({
        getChildren: () => [],
        machineId: 'fixture-machine',
        controlToken: 'master',
        stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => ({
          type: 'error',
          errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
          errorMessage: 'unused',
        }),
        requestShutdown() {},
        onHappySessionWebhook() {},
        verifyRunMaterializeToken: (token) => token === 'scoped',
        recoverConnectedServiceRuntimeFailureForExecutionRun:
          scenario.bridge.recoverRuntimeFailure,
      });
      try {
        // The external clock deliberately never reaches the scheduler's next retry.
        const response = await app.inject({
          method: 'POST',
          url: '/connected-service-run/recover-runtime-failure',
          headers: { 'x-happier-daemon-token': 'scoped' },
          payload: {
            runId,
            runnerPid,
            activationId: materialized.activationId,
            nativeResumeId: 'native-partial-checkpoint',
            interruptedOriginId: 'off-failed-turn',
            classification: {
              ...scenario.classification(materialized),
              kind: failureKind === 'capacity' ? 'capacity' : 'usage_limit',
              limitCategory:
                failureKind === 'capacity' ? 'capacity' : 'usage_limit',
              quotaScope: failureKind === 'capacity' ? 'provider' : 'account',
              providerLimitId: null,
              resetsAtMs: failureKind === 'capacity' ? null : 20_000,
            },
          },
        });
        expect(response.json()).toEqual({
          status: 'failed',
          reason: 'continuation_disabled',
        });
        expect(
          scenario.recoveryScheduler.read(
            connectedServiceRecoveryScopeKey({ kind: 'run', runId }),
          ),
        ).toMatchObject({ status: 'waiting' });
        expect(scenario.commits).toEqual([]);
      } finally {
        await app.close();
      }
    },
  );

  it.each([0, 2, 3])(
    'preserves accepted work or recovers %i explicit rejected members through the composed corridor',
    async (rejectCount) => {
      let active: Materialization | null = null;
      const requests: AgentExecutionRunOpenRequest[] = [];
      const openedMembers: string[] = [];
      const processBoundaries: Awaited<ReturnType<typeof createCodexProcessBoundary>>[] =
        [];
      let processBoundary: Awaited<ReturnType<
        typeof createCodexProcessBoundary
      >> | null = null;
      const host = createLazyExecutionRunHostRuntime({
        resolveRuntime: async () => {
          active = await scenario.materialize();
          const materialization = active;
          const failure = scenario.classification(materialization);
          // Prove the admitted Codex materializer produced the native auth read by
          // the Agent process. These are synthetic fixture credentials only.
          const nativeAuth = JSON.parse(
            await readFile(
              join(materialization.env.CODEX_HOME!, 'auth.json'),
              'utf8',
            ),
          );
          expect(nativeAuth.tokens.account_id).toBe(
            `test-account-${failure.profileId}`,
          );
          openedMembers.push(failure.profileId!);
          const lease =
            scenario.runtimeRegistry.agentRuntimesByAgentId.get('codex');
          if (!lease?.hasPrimaryRuntime)
            throw new Error('Admitted Codex native runtime unavailable');
          const runtime = await lease.createRuntime({
            signal: lease.retirementSignal,
          });
          const open = runtime.sessions?.open as AgentConversationOpener | undefined;
          if (!open) throw new Error('Admitted Codex opener unavailable');
          processBoundary = await createCodexProcessBoundary(
            scenario.prepareAgentNativeLaunch,
            rejectCount > 0 && openedMembers.length <= rejectCount,
          );
          processBoundaries.push(processBoundary);
          const boundaryServices = {
            ...createUnavailablePluginServices(),
            exec: processBoundary.exec,
            logger: {
              debug() {},
              info() {},
              warn() {},
              error() {},
              diagnostic() {},
            },
          };
          const contextFactory =
            createNativeAgentExecutionRunContextLeaseFactory({
              lease,
              runId,
              controllerOccurrenceId: 'controller-1',
              callId: 'call-1',
              sidechainId: 'sidechain-1',
              runtimeRegistry: scenario.runtimeRegistry,
              directory: '/fixture',
              machineId: 'fixture-machine',
              accountSettings: null,
              permissionMode: 'read_only',
              start: { intent: 'delegate' },
              agent: scenario.engine.agent,
              sourceEnvironment: materialization.env,
              refreshRuntimeAuthViaDaemon: (request) =>
                scenario.bridge.refreshRuntimeAuth({
                  ...request,
                  runId,
                  runnerPid,
                  activationId: materialization.activationId,
                  selection:
                    ConnectedServiceRuntimeAuthRefreshSelectionSchema.parse(
                      request.selection,
                    ),
                }),
            });
          return createNativeAgentExecutionRunHostRuntime({
            runtime,
            openRun: async (request, context) => {
              const files =
                await context.executionRun.services.nativeHome!.readFiles([
                  'auth.json',
                ]);
              expect(
                JSON.parse(new TextDecoder().decode(files['auth.json']))
                  .tokens.account_id,
              ).toBe(`test-account-${failure.profileId}`);
              expect(
                context.executionRun.services.auth?.services
                  .refreshRuntimeAuth,
              ).toBeTypeOf('function');
              expect(context).not.toHaveProperty('session');
              requests.push(request);
              return open(request, context);
            },
            services: Promise.resolve(boundaryServices),
            lease,
            createExecutionRunContext: contextFactory,
            options: {
              cwd: '/fixture',
              runId,
              scope: 'detached',
              backendId: 'codex',
              permissionMode: 'read_only',
              isolation: { env: materialization.env },
              configuration: {
                mode: { value: null, updatedAtMs: 0 },
                model: { value: modelId, updatedAtMs: 0 },
                permissionIntent: { value: 'read-only', updatedAtMs: 0 },
                options: {},
              },
              start: {
                intent: 'delegate',
                localInputId: 'same-unaccepted-input',
              },
            },
            supportsResume: false,
          });
        },
        recoverRejectedStart: async (error) => {
          if (!(error instanceof ExecutionRunRejectedStartError) || !active)
            return false;
          const result = await scenario.bridge.recoverRejectedStart({
            runId,
            runnerPid,
            activationId: active.activationId,
            modelId,
            classification: error.classification,
          });
          if (!result.ok)
            throw Object.assign(new Error(result.errorMessage), {
              executionRunErrorCode: result.errorCode,
            });
          return true;
        },
      });
      try {
        if (rejectCount === 3)
          await expect(
            host.provisionRuntime({ initialPrompt: 'unchanged input' }),
          ).rejects.toMatchObject({
            executionRunErrorCode: 'connected_service_run_model_unavailable',
            message: expect.stringContaining(modelId),
          });
        else {
          await host.provisionRuntime({ initialPrompt: 'unchanged input' });
          await processBoundary!.finish(rejectCount === 0);
          if (rejectCount === 0)
            await expect(host.waitForTurnCompletion?.()).rejects.toThrow();
          else await host.waitForTurnCompletion?.();
        }
        const expectedMembers = rejectCount === 0 ? ['first'] : memberIds;
        expect(openedMembers).toEqual(expectedMembers);
        // Currentness checks may repeat an exact member read. Preserve the
        // transition order and service identity, including a wrong revisit.
        const credentialReadTargets = scenario.credentialReads.filter(
          (ref, index, refs) => {
            const previousRef = refs[index - 1];
            return (
              !previousRef ||
              !sameQualifiedConnectedAccountRef(previousRef, ref)
            );
          },
        );
        expect(credentialReadTargets).toEqual(
          expectedMembers.map((accountId) => ({ service, accountId })),
        );
        expect(scenario.commits).toEqual(
          rejectCount === 0 ? [] : ['second', 'third'],
        );
        expect(
          processBoundaries.map(
            (boundary) =>
              boundary.rpcRequests.filter(
                (request) => request.method === 'thread/start',
              ).length,
          ),
        ).toEqual(expectedMembers.map(() => 1));
        expect(
          processBoundaries.map(
            (boundary) =>
              boundary.rpcRequests.filter(
                (request) => request.method === 'turn/start',
              ).length,
          ),
        ).toEqual(
          expectedMembers.map((_, index) =>
            rejectCount === 0 || index >= rejectCount ? 1 : 0,
          ),
        );
        expect(
          requests.map(
            (request) =>
              request.kind === 'create' && {
                input: request.input,
                localInputId: request.localInputId,
              },
          ),
        ).toEqual(
          expectedMembers.map(() => ({
            input: { text: 'unchanged input' },
            localInputId: 'same-unaccepted-input',
          })),
        );
        expect(
          scenario
            .group()
            .members.slice(0, rejectCount)
            .every(
              (member) =>
                member.state.modelUnavailableUntilMsByModelId?.[modelId] ===
                1_000 + scenario.group().policy.cooldownMs,
            ),
        ).toBe(true);
        if (rejectCount === 0) {
          expect(scenario.group().runtimeStateRevision).toBe(0);
          expect(requests).toHaveLength(1);
          expect(scenario.commits).toEqual([]);
        }
      } finally {
        await host.dispose();
      }
    },
  );

  it('refuses stale activation and mismatched retained member evidence before any pool write', async () => {
    try {
      const active = await scenario.materialize();
      const failure = scenario.classification(active);
      const request = {
        runId,
        runnerPid,
        activationId: active.activationId,
        modelId,
        classification: failure,
      };
      await expect(
        scenario.bridge.recoverRejectedStart({
          ...request,
          activationId: '00000000-0000-4000-8000-000000000000',
        }),
      ).resolves.toMatchObject({
        ok: false,
        errorCode: 'connected_service_run_activation_stale',
      });
      for (const mismatch of [
        { profileId: 'second' },
        { groupId: 'another-pool' },
        { groupGeneration: 8 },
        { expectedCredentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb' },
        { providerLimitId: 'another-model' },
      ])
        await expect(
          scenario.bridge.recoverRejectedStart({
            ...request,
            classification: { ...failure, ...mismatch },
          }),
        ).resolves.toMatchObject({
          ok: false,
          errorCode: 'connected_service_run_materialization_blocked',
        });
      await expect(
        scenario.bridge.recoverRejectedStart({
          ...request,
          modelId: 'another-model',
          classification: { ...failure, providerLimitId: 'another-model' },
        }),
      ).resolves.toMatchObject({
        ok: false,
        errorCode: 'connected_service_run_materialization_blocked',
      });
      const replacement = await scenario.materialize();
      expect(replacement.activationId).not.toBe(active.activationId);
      await expect(
        scenario.bridge.recoverRejectedStart(request),
      ).resolves.toMatchObject({
        ok: false,
        errorCode: 'connected_service_run_activation_stale',
      });
      scenario.revokeRunner();
      await expect(
        scenario.bridge.recoverRejectedStart({
          ...request,
          activationId: replacement.activationId,
        }),
      ).resolves.toMatchObject({
        ok: false,
        errorCode: 'connected_service_run_activation_stale',
      });
      expect(scenario.commits).toEqual([]);
      expect(scenario.group().runtimeStateRevision).toBe(0);
    } finally {
      await scenario.release();
    }
  });

  function createRefreshCoordinator(
    onAuthUpdated?: ConstructorParameters<
      typeof ConnectedServiceRefreshCoordinator
    >[0]['onAuthUpdated'],
  ) {
    vi.stubGlobal('fetch', scenario.providerFetch);
    let mutations = 0;
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api: scenario.api,
      credentials: scenario.credentials,
      runtimeRegistry: scenario.runtimeTargetRegistry,
      machineIdProvider: () => 'fixture-machine',
      activeServerDir: join(scenario.root, 'server'),
      baseDir: scenario.baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => 1_000,
      ...(onAuthUpdated ? { onAuthUpdated } : {}),
      processEnv: {
        NODE_ENV: 'test',
        HOME: scenario.root,
        CODEX_HOME: join(scenario.root, 'native-source'),
      },
      resolveQualifiedPurposeBindingSnapshot: async (input) =>
        resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId: input.agentId,
          bindings: ConnectedServiceBindingsV2Schema.parse(
            input.connectedServicesBindingsRaw,
          ),
          contributions: scenario.runtimeRegistry.contributes,
        }),
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4',
        establishedRuntimeOwner: scenario.established,
        readCredential: scenario.readCredential,
        readGroup: async () => scenario.group(),
        acquireRefreshLease: async ({ lease: raw }) => {
          const lease =
            QualifiedConnectedAccountRefreshLeaseV4Schema.parse(raw);
          expect(lease.ref.accountId).toBe('first');
          expect(lease.expectedCredentialRevision).toBe(
            scenario.credentialRevisions.get('first'),
          );
          return {
            acquired: true,
            leaseUntil: 31_000,
            ownerId: lease.ownerId,
            credentialRevision: lease.expectedCredentialRevision,
          };
        },
        mutateCredential: async ({ mutation: raw }) => {
          const mutation =
            QualifiedConnectedAccountCredentialMutationV4Schema.parse(raw);
          expect(mutation.ref.accountId).toBe('first');
          expect(mutation.expectedCredentialRevision).toBe(
            scenario.credentialRevisions.get('first'),
          );
          const plaintext = openQualifiedConnectedAccountContentEnvelope({
            kind: 'credential',
            accountMode: 'plain',
            envelope: mutation.content,
          });
          const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({
            ref: mutation.ref,
            authenticationModeId: mutation.authenticationModeId,
            plaintext,
            metadata: mutation.metadata,
          });
          scenario.records.set(
            'first',
            ConnectedServiceCredentialRecordV1Schema.parse(
              projectQualifiedConnectedAccountCredentialPlaintextV1({
                ref: mutation.ref,
                authenticationModeId: mutation.authenticationModeId,
                payload,
                metadata: mutation.metadata,
                now: 1_000,
              }),
            ),
          );
          scenario.credentialMetadata.set('first', mutation.metadata);
          mutations += 1;
          const updatedRevision =
            mutations === 1
              ? 'csr_bbbbbbbbbbbbbbbbbbbbbb'
              : 'csr_cccccccccccccccccccccc';
          scenario.credentialRevisions.set('first', updatedRevision);
          return {
            success: true,
            credentialRevision: updatedRevision,
            configurationRevision: null,
          };
        },
        mutateCredentialHealth: async () => ({
          credentialRevision: scenario.credentialRevisions.get('first')!,
          configurationRevision: null,
        }),
      },
    });
    scenario.setRefreshCoordinator(coordinator);
    return coordinator;
  }

  function refreshRequest(
    materialized: Materialization,
    requestedRunId = runId,
    attemptId = 'native-proof-1',
    expectedRevision = revision,
  ) {
    const selection = readConnectedServiceChildSelectionsFromEnv(
      materialized.env,
    )?.get(serviceId);
    if (selection?.kind !== 'group')
      throw new Error('Expected actual pool selection');
    const {
      credentialRevision: _credentialRevision,
      policy: _policy,
      ...identity
    } = selection;
    return {
      runId: requestedRunId,
      runnerPid,
      activationId: materialized.activationId,
      serviceId,
      refreshAttemptId: attemptId,
      expectedCredentialRevision: expectedRevision,
      selection: identity,
    };
  }

  it('refreshes an emitted auth-expired Run failure before pool recovery and continues the retained native checkpoint', async () => {
    const materialized = await scenario.materialize();
    createRefreshCoordinator();
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'fixture-machine',
      controlToken: 'master',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'unused',
      }),
      requestShutdown() {},
      onHappySessionWebhook() {},
      verifyRunMaterializeToken: (token) => token === 'scoped',
      recoverConnectedServiceRuntimeFailureForExecutionRun:
        scenario.bridge.recoverRuntimeFailure,
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/connected-service-run/recover-runtime-failure',
        headers: { 'x-happier-daemon-token': 'scoped' },
        payload: {
          runId,
          runnerPid,
          activationId: materialized.activationId,
          nativeResumeId: 'native-partial-checkpoint',
          interruptedOriginId: 'auth-expired-native-turn',
          classification: {
            ...scenario.classification(materialized),
            kind: 'auth_expired',
            limitCategory: 'auth_invalid',
            quotaScope: 'account',
            providerLimitId: null,
          },
        },
      });
      expect(response.json()).toEqual({
        status: 'continue',
        input: 'Continue where you left off',
        rematerialize: false,
      });
      expect(scenario.providerExchanges()).toBe(1);
      expect(scenario.commits).toEqual([]);
      expect(
        JSON.parse(
          await readFile(
            join(materialized.env.CODEX_HOME!, 'auth.json'),
            'utf8',
          ),
        ).tokens.access_token,
      ).toBe('refreshed-access-1');
      expect(
        scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId)
          ?.activeBindings[0]?.credentialRevision,
      ).toBe('csr_bbbbbbbbbbbbbbbbbbbbbb');
    } finally {
      await app.close();
    }
  });

  it('settles native refresh proof only after the exact retained Run home adopts the CAS revision', async () => {
    const materialized = await scenario.materialize();
    createRefreshCoordinator();
    const request = refreshRequest(materialized);
    const originalTarget =
      scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId);
    const gate = scenario.holdProviderExchange();
    let notifySettlement!: (
      proof: Awaited<ReturnType<typeof scenario.bridge.refreshRuntimeAuth>>,
    ) => void;
    const settlement = new Promise<
      Awaited<ReturnType<typeof scenario.bridge.refreshRuntimeAuth>>
    >((resolve) => {
      notifySettlement = resolve;
    });
    const controlToken = 'synthetic-master-control-token';
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'fixture-machine',
      controlToken,
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'unused',
      }),
      requestShutdown() {},
      onHappySessionWebhook() {},
      verifyRunMaterializeToken: (token) =>
        token === deriveConnectedServiceRunMaterializeToken(controlToken),
      refreshConnectedServiceRuntimeAuthForExecutionRun: async (input) => {
        const proof = await scenario.bridge.refreshRuntimeAuth(input);
        notifySettlement(proof);
        return proof;
      },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (!address || typeof address === 'string')
      throw new Error('Expected HTTP listener');
    const target = { pid: process.pid, httpPort: address.port, controlToken };
    try {
      const acknowledgment =
        requestExecutionRunConnectedServiceRuntimeAuthRefresh(request, {
          target,
          timeoutMs: 100,
        });
      expect(await Promise.race([gate.entered, settlement])).toBeUndefined();
      expect(await acknowledgment).toEqual({
        status: 'pending',
        refreshAttemptId: request.refreshAttemptId,
      });
      gate.resume();
      const result = await settlement;
      const updatedRevision = 'csr_bbbbbbbbbbbbbbbbbbbbbb';
      expect(result).toEqual({
        status: 'refreshed',
        result: {
          credentialRevision: updatedRevision,
          accessToken: 'refreshed-access-1',
          providerAccountId: 'test-account-first',
        },
      });
      expect(
        scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId),
      ).not.toBe(originalTarget);
      const auth = JSON.parse(
        await readFile(join(materialized.env.CODEX_HOME!, 'auth.json'), 'utf8'),
      );
      expect(auth.tokens.access_token).toBe('refreshed-access-1');
      expect(auth.tokens.account_id).toBe('test-account-first');
      // The original response may be lost after the daemon settles. The same scoped
      // attempt with its original basis must recover the proof without rotating again.
      expect(
        await requestExecutionRunConnectedServiceRuntimeAuthRefresh(request, {
          target,
          timeoutMs: 120_000,
        }),
      ).toEqual(result);
      expect(scenario.providerExchanges()).toBe(1);
      expect(
        await scenario.bridge.refreshRuntimeAuth({
          ...request,
          refreshAttemptId: 'unadmitted-old-basis',
        }),
      ).toMatchObject({ status: 'unavailable' });
      const {
        expectedCredentialRevision: _expectedRevision,
        ...missingRevision
      } = request;
      expect(
        // @ts-expect-error The untrusted request deliberately omits its required credential fence.
        await scenario.bridge.refreshRuntimeAuth(missingRevision),
      ).toMatchObject({ status: 'unavailable' });
      expect(
        await scenario.bridge.refreshRuntimeAuth({
          ...request,
          refreshAttemptId: 'native-proof-2',
          expectedCredentialRevision: updatedRevision,
        }),
      ).toEqual({
        status: 'refreshed',
        result: {
          credentialRevision: 'csr_cccccccccccccccccccccc',
          accessToken: 'refreshed-access-2',
          providerAccountId: 'test-account-first',
        },
      });
      expect(
        JSON.parse(
          await readFile(
            join(materialized.env.CODEX_HOME!, 'auth.json'),
            'utf8',
          ),
        ).tokens.access_token,
      ).toBe('refreshed-access-2');
      expect(scenario.providerExchanges()).toBe(2);
      await scenario.bridge.release(request);
      expect(await scenario.bridge.refreshRuntimeAuth(request)).toMatchObject({
        status: 'unavailable',
      });
      expect(scenario.commits).toEqual([]);
      expect(scenario.group().generation).toBe(7);
    } finally {
      gate.resume();
      await app.close();
    }
  });

  it('retains both scoped continuation proofs when live Runs coalesce one credential exchange', async () => {
    const first = await scenario.materialize();
    const secondId = 'second-live-run';
    const second = await scenario.materialize(secondId);
    createRefreshCoordinator();
    const gate = scenario.holdProviderExchange();
    const firstRequest = refreshRequest(first);
    const secondRequest = refreshRequest(
      second,
      secondId,
      'second-run-attempt',
    );
    const firstRefresh = scenario.bridge.refreshRuntimeAuth(firstRequest);
    expect(await Promise.race([gate.entered, firstRefresh])).toBeUndefined();
    const secondRefresh = scenario.bridge.refreshRuntimeAuth(secondRequest);
    gate.resume();
    const [firstProof, secondProof] = await Promise.all([
      firstRefresh,
      secondRefresh,
    ]);
    expect(firstProof).toMatchObject({ status: 'refreshed' });
    expect(secondProof).toEqual(firstProof);
    expect(await scenario.bridge.refreshRuntimeAuth(firstRequest)).toEqual(
      firstProof,
    );
    expect(await scenario.bridge.refreshRuntimeAuth(secondRequest)).toEqual(
      secondProof,
    );
    expect(scenario.providerExchanges()).toBe(1);
    for (const active of [first, second])
      expect(
        JSON.parse(
          await readFile(join(active.env.CODEX_HOME!, 'auth.json'), 'utf8'),
        ).tokens.access_token,
      ).toBe('refreshed-access-1');
  });

  it('settles both acknowledgments when an identical Run attempt is retried during its pending exchange', async () => {
    const materialized = await scenario.materialize();
    createRefreshCoordinator();
    const gate = scenario.holdProviderExchange();
    const request = refreshRequest(materialized);
    const first = scenario.bridge.refreshRuntimeAuth(request);
    await gate.entered;
    const duplicate = scenario.bridge.refreshRuntimeAuth(request);
    gate.resume();
    const firstProof = await first;
    expect(firstProof).toMatchObject({ status: 'refreshed' });
    expect(await duplicate).toEqual(firstProof);
    expect(scenario.providerExchanges()).toBe(1);
  });

  it('refuses a refreshed proof when writing the exact retained native home fails', async () => {
    const materialized = await scenario.materialize();
    createRefreshCoordinator();
    if (!materialized.env.CODEX_HOME)
      throw new Error('Expected retained native home');
    const targetParent = dirname(materialized.env.CODEX_HOME);
    await rename(targetParent, `${targetParent}.previous`);
    await writeFile(targetParent, 'synthetic non-directory target parent');
    try {
      const result = await scenario.bridge.refreshRuntimeAuth(
        refreshRequest(materialized),
      );
      expect(result.status).not.toBe('refreshed');
      expect(
        scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId)
          ?.connectedServiceSelections[0]?.credentialRevision,
      ).toBe(revision);
      expect(scenario.providerExchanges()).toBe(1);
    } finally {
      await rm(targetParent);
      await rename(`${targetParent}.previous`, targetParent);
    }
  });

  it('refuses a proof for a newer group generation even when the account remains the same', async () => {
    const materialized = await scenario.materialize();
    createRefreshCoordinator();
    const gate = scenario.holdProviderExchange();
    const pending = scenario.bridge.refreshRuntimeAuth(
      refreshRequest(materialized),
    );
    await gate.entered;
    scenario.advanceGroupGeneration();
    gate.resume();
    expect((await pending).status).not.toBe('refreshed');
    expect(
      scenario.runtimeTargetRegistry.getRunTargetByRunKey(runId)
        ?.connectedServiceSelections[0]?.credentialRevision,
    ).toBe(revision);
  });

  it.each(['same_runner', 'runner_replaced', 'member_changed'] as const)(
    'fences genuine Session %s adoption across a cached acknowledgment and a second exchange',
    async (transition) => {
      const sessionId = 'genuine-refresh-session';
      const sessionPid = 4343;
      const materializeProfile = async (profileId: string) =>
        await resolveConnectedServiceAuthForSpawn({
          agentId: 'codex',
          sessionId,
          materializationKey: sessionId,
          connectedServicesBindingsRaw: {
            v: 2,
            bindingsByServiceId: {
              [serviceId]: {
                source: 'connected',
                selection: 'profile',
                profileId,
              },
            },
          },
          activeServerDir: join(scenario.root, 'server'),
          baseDir: scenario.baseDir,
          credentials: scenario.credentials,
          api: scenario.api,
          nowMs: () => 1_000,
          qualifiedConnectedAccountApi: scenario.qualifiedConnectedAccountApi,
          processEnv: {
            NODE_ENV: 'test',
            HOME: scenario.root,
            CODEX_HOME: join(scenario.root, 'native-source'),
          },
          resolveQualifiedPurposeBindingSnapshot: (bindings) =>
            resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
              agentId: 'codex',
              bindings,
              contributions: scenario.runtimeRegistry.contributes,
            }),
          activateQualifiedPurposeBindings: (snapshot) =>
            scenario.purposeOwner.activateSessionPurposeBindings({
              sessionId,
              purposes: snapshot.purposes,
              bindings: snapshot.bindings,
            }),
        });
      const launchMaterialized = await materializeProfile('second');
      if (!launchMaterialized?.env.CODEX_HOME)
        throw new Error('Expected account A launch home');
      const launchAuthPath = join(
        launchMaterialized.env.CODEX_HOME,
        'auth.json',
      );
      const launchAuth = await readFile(launchAuthPath, 'utf8');
      expect(JSON.parse(launchAuth).tokens.account_id).toBe(
        'test-account-second',
      );
      await launchMaterialized.materializationPurposeLease?.dispose();
      const materialized = await materializeProfile('first');
      if (!materialized)
        throw new Error('Expected genuine Session materialization');
      expect(materialized.env.CODEX_HOME).not.toBe(
        launchMaterialized.env.CODEX_HOME,
      );
      scenario.runtimeTargetRegistry.registerTarget({
        pid: sessionPid,
        agentId: 'codex',
        sessionId,
        materializationKey: sessionId,
        connectedServicesBindingsRaw: materialized.connectedServicesBindings,
        connectedServiceSelectionsEnv: materialized.env,
      });
      const coordinator = createRefreshCoordinator(async () => {
        const target = scenario.runtimeTargetRegistry.getBySessionId(sessionId);
        if (!target)
          throw new Error(
            'Expected Session target during native auth application',
          );
        const selectedEnv = serializeConnectedServiceChildSelectionValues(
          target.connectedServiceSelections.map((selection) => ({
            ...selection,
            credentialRevision: scenario.credentialRevisions.get('first')!,
            ...(transition === 'member_changed' && selection.kind === 'profile'
              ? { profileId: 'second' }
              : {}),
          })),
        );
        if (!selectedEnv)
          throw new Error('Expected refreshed Session selection');
        // This is the same canonical registration performed by the real hot-apply
        // owner before its onAuthUpdated callback returns, not a mocked settlement.
        coordinator.registerSpawnTarget({
          ...target,
          agentId: 'codex',
          materializationKey: sessionId,
          connectedServiceSelectionsEnv: {
            ...target.connectedServiceSelectionsEnv,
            [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: selectedEnv,
          },
        });
        if (transition === 'runner_replaced') scenario.revokeRunner();
      });
      const handler = createSessionConnectedServiceRuntimeAuthRefreshHandler({
        registry: scenario.runtimeTargetRegistry,
        resolveDaemonAuthBridge: scenario.resolveDaemonAuthBridge,
        captureSessionAuthority: scenario.captureSessionAuthority,
      });
      const request = {
        sessionId,
        refreshAttemptId: 'session-refresh-1',
        expectedCredentialRevision: revision,
        selection: { kind: 'profile' as const, serviceId, profileId: 'first' },
      };
      const gate = scenario.holdProviderExchange();
      try {
        const firstRefresh = handler(request);
        await gate.entered;
        const duplicateRefresh = handler(request);
        gate.resume();
        const first = await firstRefresh;
        if (transition !== 'same_runner') {
          expect(first).toMatchObject({
            ok: false,
            errorCode: 'connected_service_session_refresh_forbidden',
          });
          expect(await duplicateRefresh).toMatchObject({
            ok: false,
            errorCode: 'connected_service_session_refresh_forbidden',
          });
          return;
        }
        expect(first).toEqual({
          ok: true,
          result: {
            status: 'refreshed',
            result: {
              credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
              accessToken: 'refreshed-access-1',
              providerAccountId: 'test-account-first',
            },
          },
        });
        expect(await duplicateRefresh).toEqual(first);
        expect(await handler(request)).toEqual(first);
        expect(scenario.providerExchanges()).toBe(1);
        expect(
          await handler({
            ...request,
            refreshAttemptId: 'session-refresh-2',
            expectedCredentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb',
          }),
        ).toEqual({
          ok: true,
          result: {
            status: 'refreshed',
            result: {
              credentialRevision: 'csr_cccccccccccccccccccccc',
              accessToken: 'refreshed-access-2',
              providerAccountId: 'test-account-first',
            },
          },
        });
        expect(scenario.providerExchanges()).toBe(2);
        expect(
          JSON.parse(
            await readFile(
              join(materialized.env.CODEX_HOME!, 'auth.json'),
              'utf8',
            ),
          ).tokens.access_token,
        ).toBe('refreshed-access-2');
        expect(
          scenario.runtimeTargetRegistry.getBySessionId(sessionId)
            ?.connectedServiceSelections[0]?.credentialRevision,
        ).toBe('csr_cccccccccccccccccccccc');
        expect(await readFile(launchAuthPath, 'utf8')).toBe(launchAuth);
      } finally {
        gate.resume();
        scenario.runtimeTargetRegistry.unregisterPid(sessionPid);
        await materialized.materializationPurposeLease?.dispose();
        await materialized.cleanupOnExit?.();
        await launchMaterialized.materializationPurposeLease?.dispose();
        await launchMaterialized.cleanupOnExit?.();
      }
    },
  );
});
