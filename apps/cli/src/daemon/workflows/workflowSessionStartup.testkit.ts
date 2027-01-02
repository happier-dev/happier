import axios from 'axios';
import { vi } from 'vitest';
import { ConnectedAccountCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { SessionCreationTargetPreparationRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import * as persistence from '@/persistence';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, FeaturesResponseSchema } from '@happier-dev/protocol';
import assert from 'node:assert/strict';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { SessionSpawnNewInputV2Schema, projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createProductionFreshWorkflowSessionConversation, type WorkflowSessionStartup } from './sessionStepExecutor';
import type { WorkflowActionExecutor } from './coordinator';
import { runObservedWorkflowSessionStartup } from './workflowSessionStartup';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';

/** Real installed Action/operation owners; callers replace only Home and Machine boundaries. */
export function createAdmittedWorkflowSessionHost(
  deps: Parameters<typeof createProductionFreshWorkflowSessionConversation>[0],
  /** This Machine's own registered installation, as its daemon holds it. */
  sessionCreationInstallation?: Parameters<typeof runObservedWorkflowSessionStartup>[1]['sessionCreationInstallation'],
  cleanupOnFailure: () => Promise<void> = async () => {},
  readMachineMetadataSnapshot?: Parameters<typeof runObservedWorkflowSessionStartup>[1]['readMachineMetadataSnapshot'],
) {
  const scope = { accountId: readAccountIdFromToken(deps.credentials.token) ?? 'account-1', machineId: deps.machineId };
  const operations = createHostActionOperationRuntime({ machineId: deps.machineId,
    resolveAccountId: async () => scope.accountId,
    supportsCoreCancellation: (actionId, input) => actionId === 'session.spawn_new'
      && typeof input === 'object' && input !== null && 'executionTarget' in input
      && typeof input.executionTarget === 'object' && input.executionTarget !== null
      && 'machineId' in input.executionTarget && input.executionTarget.machineId === deps.machineId,
  });
  const { executor } = createCliActionExecutorHarness({ credentials: deps.credentials, token: deps.credentials.token,
    sessionId: deps.originSessionId ?? 'workflow-test', serverId: deps.serverId, serverIdentityId: deps.serverId,
    serverHttpBaseUrl: resolveServerHttpBaseUrl(), mode: 'plain', ctx: null });
  return {
    action: deps.action ?? { executor, buildContext: async (execution: Parameters<WorkflowActionExecutor['buildContext']>[0]) => ({ ...buildWorkflowActionContext(execution),
      defaultSessionId: execution.originSessionId ?? null,
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      agentStartContext: { caller: { kind: 'originless', runId: execution.runId, runDepth: execution.workDepth ?? deps.workDepth },
        baseline: { machineId: deps.machineId, directory: execution.workspace?.directory ?? '/' },
        roles: execution.role ? { [execution.role.roleId]: execution.role } : {}, ledSubtreeSessionIds: [],
        callerPermissionCeiling: execution.authorization.admittedPermissionCeiling,
        workDepthLimit: (execution.workDepth ?? deps.workDepth) + 1 },
    }), observeRun: async () => { throw new Error('Session birth must not start an Execution Run'); } },
    sessionStartup: deps.sessionStartup ?? ((input: Parameters<WorkflowSessionStartup>[0]) => runObservedWorkflowSessionStartup(input, {
      serverId: deps.serverId, machineId: deps.machineId, observeExecution: operations.observeExecution, rpcContext: {},
      ...(sessionCreationInstallation ? { sessionCreationInstallation } : {}),
      readMachineMetadataSnapshot: readMachineMetadataSnapshot ?? (() => ({ status: 'ready', metadataVersion: 1, metadata: {} })),
      transport: () => ({ spawn: (request, options) => callExactMachineRpc({ credentials: deps.credentials,
        machineId: deps.machineId, method: RPC_METHODS.SPAWN_HAPPY_SESSION, request, ...options }),
        resolveSpawnSessionByNonce: async (spawnNonce, options) => normalizeSpawnSessionNonceResolution(await callExactMachineRpc({ credentials: deps.credentials,
          machineId: deps.machineId, method: RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE,
          request: { spawnNonce, ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}) },
          ...(options?.signal ? { signal: options.signal } : {}) })) }),
      observeOperation: (target, options) => operations.handlers.getV2({ operationId: target.operationId,
        ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
        ...(options.includeSetupReview ? { includeSetupReview: true } : {}) }, options.signal ? { signal: options.signal } : undefined),
      cancelOperation: async target => operations.runner.cancel(scope, target.operationId), cleanupOnFailure,
    })),
  } satisfies Pick<Parameters<typeof createProductionFreshWorkflowSessionConversation>[0], 'action' | 'sessionStartup'>;
}

export function createAdmittedFreshWorkflowSessionConversation(
  deps: Parameters<typeof createProductionFreshWorkflowSessionConversation>[0],
  sessionCreationInstallation?: Parameters<typeof createAdmittedWorkflowSessionHost>[1],
  cleanupOnFailure?: Parameters<typeof createAdmittedWorkflowSessionHost>[2],
  readMachineMetadataSnapshot?: Parameters<typeof createAdmittedWorkflowSessionHost>[3],
): ReturnType<typeof createProductionFreshWorkflowSessionConversation> {
  const create = createProductionFreshWorkflowSessionConversation({ ...deps,
    ...createAdmittedWorkflowSessionHost(deps, sessionCreationInstallation, cleanupOnFailure, readMachineMetadataSnapshot) });
  return input => create({ ...input,
    startupAuthorization: input.startupAuthorization ?? { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' },
    origin: { kind: 'direct', ...input.origin,
      actionPolicy: input.origin?.actionPolicy ?? { surface: 'agent', authority: 'account_automation',
        approvalProfileId: null } },
  });
}

/** Models the private context installed by the Workflow producer for direct startup fixtures. */
export function runAdmittedObservedWorkflowSessionStartup(
  input: Parameters<typeof runObservedWorkflowSessionStartup>[0],
  host: Parameters<typeof runObservedWorkflowSessionStartup>[1],
  externalActionExecutionAuthorization?: import('@happier-dev/protocol').ExternalActionExecutionAuthorizationV1,
): ReturnType<typeof runObservedWorkflowSessionStartup> {
  const agentTarget = input.request.agentTarget ?? { kind: 'agent' as const,
    identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
  const directory = input.request.directory;
  assert(directory !== undefined, 'Workflow startup fixtures require an explicit directory');
  return runObservedWorkflowSessionStartup({ ...input,
    actionAdmission: input.actionAdmission ?? (input.retainedOperation ? undefined : {
      input: projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
        creationKey: input.creationKey, agentTarget,
        executionTarget: { serverId: host.serverId, machineId: host.machineId },
        directory: { kind: 'path', path: directory },
      })),
      context: { surface: 'agent', authority: 'account_automation', approvalProfileId: null,
        externalActionExecutionAuthorization,
        callerPermissionMode: 'yolo',
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        agentStartContext: { caller: { kind: 'originless', runId: 'workflow-test', runDepth: 0 },
          baseline: { machineId: host.machineId, directory }, roles: {},
          ledSubtreeSessionIds: [], callerPermissionCeiling: 'yolo', workDepthLimit: 1 },
        actionCaller: { kind: 'workflowRun', runId: 'workflow-test', authorization: {
          principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' } },
      },
    }),
  }, { ...host, readMachineMetadataSnapshot: host.readMachineMetadataSnapshot
    ?? (() => ({ status: 'ready', metadataVersion: 1, metadata: {} })) });
}

/** Home HTTP and Machine RPC boundaries for a fresh Workflow Session. */
export function installFreshStartupSuccessBoundaries(credentials: persistence.StoredCredentials,
  prepareAtMachine: (options: ReturnType<typeof SpawnDaemonSessionRequestSchema.parse>) => Promise<ReturnType<typeof SpawnDaemonSessionRequestSchema.parse>> = async options => options,
  sessionIdFor = (_options: ReturnType<typeof SpawnDaemonSessionRequestSchema.parse>) => 'session-created-1',
  encryption?: NonNullable<ReturnType<typeof FeaturesResponseSchema.parse>['capabilities']>['encryption'],
  beforeFeaturesReply?: () => Promise<void>) {
  const metadataBySessionId = new Map<string, ReturnType<typeof buildCommittedLaunchMetadata>>();
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
  const readyFeatures = FeaturesResponseSchema.parse({
    features: {},
    capabilities: { serverIdentity: { serverIdentityId: 'server-identity-1' }, ...(encryption ? { encryption } : {}) },
  });
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url);
    if (url.pathname === '/v1/features/authenticated' || url.pathname === '/v1/features') {
      await beforeFeaturesReply?.();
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
