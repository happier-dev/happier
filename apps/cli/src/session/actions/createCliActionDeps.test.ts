import { createProfileOperations } from '@happier-dev/protocol/profiles/profileOperations';
import { createProfileActionExecuteV1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { projectAdmittedSpawnProfileValues } from '@/daemon/spawn/resolveSpawnLaunchProfileDefaults';
import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import axios from 'axios';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  createActionExecutor,
  createRoleSourceReaderV1,
  admitAgentStartV1,
  SessionAgentSpawnPolicyV1StrictSchema,
  createProviderErrorV1,
  SessionSpawnNewResultV1Schema,
  type ActionExecutorContext,
  type ApprovalRequest,
  ProviderConnectionIdSchema,
  FeaturesResponseSchema,
  MachineOperationProtocolCapabilitiesV1Schema,
  AccountSettingsSchema,
  PluginContributionLocalIdSchema,
  PluginIdSchema,
  SessionCreationKeyV1Schema,
  deriveSessionCreationTagV1,
  buildBackendTargetKeyV2,
  computeWorkspaceSyncPolicyDigest,
  type ActionExecutorDeps,
  type WorkspaceRefV1,
  type WorkspaceSyncRelationshipV1,
} from '@happier-dev/protocol';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { projectRequesterAgentStartPolicyV1 } from '@/daemon/sessionEncryption/requesterAgentStartPolicy';
import { configuration } from '@/configuration';
import { createMutagenChangeWaitBoundary } from '@/workspaces/sync/transport/workspaceSyncBrokerClient.testkit';
import { createAuthenticationHttpStatusError, createHttpStatusError } from '@/api/client/httpStatusError';
import { RPC_ERROR_CODES, RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionRollbackRpcParamsSchema } from '@happier-dev/protocol/sessions/rollback';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { createRpcCallError, MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@happier-dev/protocol/rpcErrors';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { buildProviderSpawnErrorResult } from '@/daemon/spawn/buildProviderSpawnErrorResult';
import { WorkspaceSyncController } from '@/workspaces/sync/workspaceSyncController';
import { createWorkspaceRootOwnershipManager } from '@/workspaces/sync/workspaceSyncRootOwnership';
import { registerMachineWorkspaceSyncRpcHandlers, type MachineWorkspaceSyncRpcService } from '@/api/machine/rpcHandlers.workspaceSync';
import type { RpcHandler, RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import type { DirectSpawnedSessionTransport } from '@/session/services/createSpawnedSession';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactReadBatchInputV1Schema, ArtifactReadBatchResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import * as sessionSocketTransport from '@/session/transport/socket/sessionSocketAgentState';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { SessionCreationTargetPreparationResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { installMachineActionBootstrapBatchFixture } from '@/testkit/apiMachineTransport';

const {
  createSpawnedSession,
  sendSessionMessage,
  createCliApprovalsArtifactStore,
  emitSessionLifecycleHookEvent,
  resolveSessionTransportContext,
  listExecutionRuns,
  executeExecutionRunAction,
  callSessionRpc,
  callExactMachineRpc,
  callMachineRpc,
  hostSubagentStore,
  routeSessionGoalControl,
  routeSessionCatalogControl,
  routeSessionUsageLimitRecoveryCheckNow,
  routeSessionUsageLimitRecoveryWaitResumeCancel,
  routeSessionUsageLimitRecoveryWaitResumeEnable,
  readSettings,
  getPreferredHostName,
  setSessionModel,
  createPluginPermissionGrantActionExecutor,
  createCliReviewCommentActionExecutorFromCredentials,
  readAgentCatalogSnapshot,
  resolveReplaySeedDraft,
  fetchSessionByIdCompat,
  listSessions,
  lookupSessionsByTags,
  validateStoredAuthTokenAgainstActiveServer,
} = vi.hoisted(() => ({
  lookupSessionsByTags: vi.fn(),
  validateStoredAuthTokenAgainstActiveServer: vi.fn(),
  resolveReplaySeedDraft: vi.fn(),
  fetchSessionByIdCompat: vi.fn(),
  listSessions: vi.fn(),
  createSpawnedSession: vi.fn(),
  sendSessionMessage: vi.fn(),
  createCliApprovalsArtifactStore: vi.fn((_params: Parameters<typeof import('./approvals/artifactStore')['createCliApprovalsArtifactStore']>[0]) => ({})),
  emitSessionLifecycleHookEvent: vi.fn(),
  resolveSessionTransportContext: vi.fn(),
  listExecutionRuns: vi.fn(),
  executeExecutionRunAction: vi.fn(),
  callSessionRpc: vi.fn(),
  callExactMachineRpc: vi.fn(),
  callMachineRpc: vi.fn(),
  routeSessionGoalControl: vi.fn(),
  routeSessionCatalogControl: vi.fn(),
  routeSessionUsageLimitRecoveryCheckNow: vi.fn(),
  routeSessionUsageLimitRecoveryWaitResumeCancel: vi.fn(),
  routeSessionUsageLimitRecoveryWaitResumeEnable: vi.fn(),
  readSettings: vi.fn(),
  getPreferredHostName: vi.fn(),
  setSessionModel: vi.fn(),
  createPluginPermissionGrantActionExecutor: vi.fn(),
  createCliReviewCommentActionExecutorFromCredentials: vi.fn(),
  readAgentCatalogSnapshot: vi.fn(),
  hostSubagentStore: {
    list: vi.fn(),
    get: vi.fn(),
    watch: vi.fn(),
    upsert: vi.fn(),
    updateStatus: vi.fn(),
    complete: vi.fn(),
  },
}));

vi.mock('@/session/services/createSpawnedSession', () => ({
  createSpawnedSession,
}));

// The transcript read/decrypt behind the Replay seed is a genuine boundary; the
// real recipe builder stays in the path so a delegation test still proves the
// composed lineage the creator receives.
vi.mock('@/session/replay/resolveReplaySeedDraft', () => ({
  resolveReplaySeedDraft,
}));

vi.mock('@/session/transport/http/sessionsHttp', async () => {
  const actual = await vi.importActual<any>('@/session/transport/http/sessionsHttp');
  return {
    ...actual,
    fetchSessionByIdCompat,
    lookupSessionsByTags,
  };
});

function mockProjectRowReads(workspaceRefs: readonly WorkspaceRefV1[], relationships: readonly WorkspaceSyncRelationshipV1[]) {
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (!url.endsWith('/v1/account/encryption')) throw new Error(`Unexpected Project row GET ${url}`);
    return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
  });
  vi.spyOn(axios, 'post').mockImplementation(async url => {
    if (!url.endsWith('/v1/account/project-rows/list')) throw new Error(`Unexpected Project row POST ${url}`);
    const graphKey = { kind: 'relationship-graph' as const };
    return { status: 200, data: { status: 'listed', coverage: 'complete', rows: [
      ...workspaceRefs.map(value => {
        const key = { kind: 'workspace-ref' as const, serverId: value.serverId, id: value.id };
        return { key, revision: 1, content: { t: 'plain', v: { key, value } } };
      }),
      { key: graphKey, revision: 1, content: { t: 'plain', v: { key: graphKey, value: { relationships } } } },
    ] } };
  });
}

let machineOperationProtocolCapabilities: {
  capabilities: ReturnType<typeof MachineOperationProtocolCapabilitiesV1Schema.parse>; revision: number;
};

// Every Action composition consumes the real Artifact/organization factory.
// Individual tests replace its HTTP boundary or explicitly observe its ports.
beforeEach(async () => {
  readSettings.mockReset();
  readSettings.mockResolvedValue({ servers: {} });
  machineOperationProtocolCapabilities = {
    capabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({ sessionSpawn: { protocolVersions: [1] } }), revision: 1,
  };
  callExactMachineRpc.mockReset();
  callExactMachineRpc.mockImplementation(async ({ method, request }) => {
    if (method !== RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT
      && method !== RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE) return readyMachineRpc({ method });
    return SessionCreationTargetPreparationResultV1Schema.parse({
      ok: true, directory: request.directory.path, directoryKind: 'path', directoryCreationRequired: false, checkout: null,
    });
  });
  callMachineRpc.mockReset();
  callMachineRpc.mockImplementation(readyMachineRpc);
  // The remote Machine publishes plain metadata before creation selects defaults.
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path.startsWith('/v1/machines/')) return { status: 200, data: { machine: MachinePublishedRowV1Schema.parse({
      id: decodeURIComponent(path.slice('/v1/machines/'.length)), managedMachineRef: null,
      metadata: encodePlainMachineStoredContent(MachinePublishedMetadataV1Schema.parse({
        host: 'machine.test', platform: 'linux', happyCliVersion: '0.3.0',
        homeDir: '/home/test', happyHomeDir: '/home/test/.happier',
      })), metadataVersion: 1,
      daemonState: null, daemonStateVersion: 0, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      storageMode: 'plain', revokedAt: null, replacedByMachineId: null,
      operationProtocolCapabilities: machineOperationProtocolCapabilities.capabilities,
      operationProtocolCapabilitiesRevision: machineOperationProtocolCapabilities.revision,
    }) } };
    throw new Error(`Unexpected Action GET ${path}`);
  });
  // Session creation reads managed Home defaults through this HTTP boundary.
  vi.spyOn(axios, 'request').mockImplementation(async request => {
    if (new URL(String(request.url)).pathname !== '/v1/home/governance/get') {
      throw new Error(`Unexpected Home Action ${request.url}`);
    }
    return { status: 200, data: HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }) };
  });
  const actual = await vi.importActual<typeof import('./approvals/artifactStore')>('./approvals/artifactStore');
  createCliApprovalsArtifactStore.mockImplementation(actual.createCliApprovalsArtifactStore);
});
afterEach(() => {
  vi.restoreAllMocks();
  resetActiveAccountSettingsSnapshotForTests();
});

describe('workspace sync read Action transport', () => {
  it('lists an explicit controller without querying Project topology', async () => {
    const readRows = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Project rows unavailable'));
    const result = {
      controllerMachineId: 'machine-a', sets: [], relationships: [], remoteRelationships: [], discoveryAvailable: true,
      membership: { workspaceRefId: null, found: null },
    };
    callMachineRpc.mockResolvedValueOnce(result);
    const deps = createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null },
      serverId: 'server-a', serverIdentityId: 'server-a', serverHttpBaseUrl: 'https://server-a.example.test',
      sessionId: 'session-c', mode: 'plain', ctx: null,
      rawSession: { machineId: 'machine-a', path: '/c', metadata: {} },
    });
    const signal = new AbortController().signal;
    await expect(deps.workspaceSyncRelationshipsList?.({ input: { controllerMachineId: 'machine-a' }, signal }))
      .resolves.toEqual(result);
    expect(readRows).not.toHaveBeenCalled();
    expect(callMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-a', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST, request: {}, signal,
    }));
  });

  it('routes a clean spoke to its current hub for all three reads', async () => {
    readSettings.mockResolvedValue({ servers: {} });
    onTestFinished(() => { readSettings.mockReset(); });
    const credentials = { token: 'token', encryption: null };
    const contentPolicy = {
      v: 1 as const, selection: 'all_files' as const,
      extraIgnorePatterns: [], extraIncludePatterns: [],
      policyDigest: computeWorkspaceSyncPolicyDigest({
        v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [],
      }),
    };
    const relation = (relationshipId: string, betaWorkspaceRefId: string) => ({
      v: 1 as const, relationshipId, controllerMachineId: 'machine-a',
      alphaWorkspaceRefId: 'workspace-a', betaWorkspaceRefId,
      mode: 'keep_both_in_sync' as const, contentPolicy,
      enabled: true, createdAtMs: 1, updatedAtMs: 1,
    });
    mockProjectRowReads(
      [
        { id: 'workspace-a', serverId: 'server-a', machineId: 'machine-a', rootPath: '/a', createdAtMs: 1 },
        { id: 'workspace-b', serverId: 'server-a', machineId: 'machine-b', rootPath: '/b', createdAtMs: 1 },
        { id: 'workspace-c', serverId: 'server-a', machineId: 'machine-c', rootPath: '/c', createdAtMs: 1 },
      ],
      [relation('rel-ab', 'workspace-b'), relation('rel-ac', 'workspace-c')],
    );
    const relationshipsResult = {
      controllerMachineId: 'machine-a',
      sets: [{ hubWorkspaceRefId: 'workspace-a', controllerMachineId: 'machine-a', relationshipIds: ['rel-ab', 'rel-ac'] }],
      relationships: [relation('rel-ab', 'workspace-b'), relation('rel-ac', 'workspace-c')].map((definition) => ({ definition, status: null })),
      remoteRelationships: [], membership: { workspaceRefId: 'workspace-c', found: true }, discoveryAvailable: true,
    };
    const conflictPage = { status: 'page' as const, relationshipId: 'rel-ab', conflicts: [], totalCount: 0, nextCursor: null };
    const inspectResult = {
      controllerMachineId: 'machine-a', hubWorkspaceRefId: 'workspace-a', path: 'src/index.ts',
      endpoints: ['workspace-a', 'workspace-b', 'workspace-c'].map((workspaceRefId) => ({
        workspaceRefId, outcome: 'observed' as const, observation: { kind: 'missing' as const }, selections: [],
      })),
      versions: [{ endpointWorkspaceRefIds: ['workspace-a', 'workspace-b', 'workspace-c'], entry: { kind: 'missing' as const } }],
      coverage: { complete: true },
    };
    callMachineRpc.mockResolvedValueOnce(relationshipsResult).mockResolvedValueOnce(conflictPage).mockResolvedValueOnce(inspectResult);
    const deps = createCliActionDeps({
      token: 'token', credentials, serverId: 'server-a', serverIdentityId: 'server-a', serverHttpBaseUrl: 'https://server-a.example.test',
      sessionId: 'session-c', mode: 'plain', ctx: null,
      rawSession: { machineId: 'machine-a', path: '/c', metadata: {} },
    });
    const signal = new AbortController().signal;
    await expect(deps.workspaceSyncRelationshipsList?.({ input: { workspaceRefId: 'workspace-c' }, signal })).resolves.toEqual(relationshipsResult);
    await expect(deps.workspaceSyncConflictsList?.({ input: { controllerMachineId: 'machine-a', relationshipId: 'rel-ab', limit: 50 }, signal })).resolves.toEqual(conflictPage);
    await expect(deps.workspaceSyncConflictInspect?.({ input: { workspaceRefId: 'workspace-c', path: 'src/index.ts' }, signal })).resolves.toEqual(inspectResult);
    expect(callMachineRpc.mock.calls.map(([request]) => [request.machineId, request.method, request.signal])).toEqual([
      ['machine-a', RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST, signal],
      ['machine-a', RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST, signal],
      ['machine-a', RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT, signal],
    ]);
    expect(callMachineRpc.mock.calls.map(([request]) => request.request)).toEqual([
      { workspaceRefId: 'workspace-c' }, { relationshipId: 'rel-ab', limit: 50 }, { workspaceRefId: 'workspace-c', path: 'src/index.ts' },
    ]);

    // A projected Agent tool follows the same public Action executor and
    // authenticated Machine route; the direct dependency is not a dead stub.
    callMachineRpc.mockResolvedValueOnce(inspectResult);
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"workspace.sync.conflict.inspect": Object.keys(ActionSurfaceSchema.shape), "workspace.sync.conflicts.list": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }),
      ...deps,

      isApprovalExecutionOriginCurrent: async () => true,
    } as ActionExecutorDeps);
    const bridge = createActionToolExecutorBridge({ surface: 'agent', executor });
    await expect(bridge.executeActionByToolName(
      'action_execute',
      { actionId: 'workspace.sync.conflict.inspect', input: { workspaceRefId: 'workspace-c', path: 'src/index.ts' } },
      'session-c',
    )).resolves.toEqual({ ok: true, result: inspectResult });
    expect(callMachineRpc).toHaveBeenLastCalledWith(expect.objectContaining({
      machineId: 'machine-a', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT,
    }));
    callMachineRpc.mockResolvedValueOnce(conflictPage).mockResolvedValueOnce(relationshipsResult);
    const mcpBridge = createActionToolExecutorBridge({ surface: 'mcp', executor });
    await expect(mcpBridge.executeActionByToolName(
      'action_spec_get', { id: 'workspace.sync.conflicts.list' }, 'session-c',
    )).resolves.toMatchObject({ ok: true, result: { actionSpec: { id: 'workspace.sync.conflicts.list' } } });
    await expect(mcpBridge.executeActionByToolName(
      'action_execute',
      { actionId: 'workspace.sync.conflicts.list', input: { controllerMachineId: 'machine-a', relationshipId: 'rel-ab', limit: 50 } },
      'session-c',
    )).resolves.toEqual({ ok: true, result: conflictPage });
    await expect(createActionToolExecutorBridge({ surface: 'cli', executor }).executeActionByToolName(
      'workspace_sync_relationships_list',
      { workspaceRefId: 'workspace-c' },
      'session-c',
    )).resolves.toEqual({ ok: true, result: relationshipsResult });
    expect(callMachineRpc.mock.calls.slice(-2).map(([request]) => [request.machineId, request.method])).toEqual([
      ['machine-a', RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST],
      ['machine-a', RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST],
    ]);
    callMachineRpc.mockRejectedValueOnce(Object.assign(new Error('Method not found'), {
      rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND,
    }));
    await expect(createActionToolExecutorBridge({ surface: 'cli', executor }).executeActionByToolName(
      'workspace_sync_relationships_list',
      { workspaceRefId: 'workspace-c' },
      'session-c',
    )).resolves.toMatchObject({ ok: false, errorCode: 'workspace_sync_update_required' });
  });
});

describe('workspace sync resolution Action transport', () => {
  function mockControllerHostFacts() {
    const get = vi.mocked(axios.get).getMockImplementation()!;
    const readHostFacts = vi.fn(async () => ({
      status: 200,
      data: { machine: {
        id: 'machine-a', kind: 'persistent', storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        active: true, revokedAt: null, replacedByMachineId: null,
        access: { custodian: { accountId: 'account', displayName: 'Account' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
      } },
    }));
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      if (config?.headers?.Accept === 'application/json;happier-machine-projection=host-facts') {
        expect(url).toBe('https://server-a.example.test/v1/machines/machine-a');
        return await readHostFacts();
      }
      return await get(url, config);
    });
    return readHostFacts;
  }

  const accountSettings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1, actions: {
    'workspace.sync.conflict.resolve': { approvalRequiredSurfaces: ['agent'] },
  }, approvalWaivedSurfaces: {
    'workspace.sync.relationships.list': ['agent'],
    'workspace.sync.conflicts.list': ['agent'],
    'workspace.sync.conflict.inspect': ['agent'],
  } } });
  beforeEach(() => {
    callMachineRpc.mockReset();
  });

  it('carries spoke Agent reads and an approved partial resolution through controller RPC', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'workspace-sync-agent-action-'));
    const hubRoot = join(fixture, 'hub');
    await mkdir(hubRoot);
    await mkdir(join(hubRoot, 'src'));
    const policy = {
      v: 1 as const, selection: 'all_files' as const,
      extraIgnorePatterns: [], extraIncludePatterns: [],
    };
    const contentPolicy = { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) };
    const relation = (relationshipId: string, betaWorkspaceRefId: string) => ({
      v: 1 as const, relationshipId, controllerMachineId: 'machine-a',
      alphaWorkspaceRefId: 'workspace-a', betaWorkspaceRefId,
      mode: 'keep_both_in_sync' as const, contentPolicy,
      enabled: true, createdAtMs: 1, updatedAtMs: 1,
    });
    const definitions = [relation('rel-ab', 'workspace-b'), relation('rel-ac', 'workspace-c')];
    const refs = [
      { id: 'workspace-a', serverId: 'server-a', machineId: 'machine-a', rootPath: hubRoot, createdAtMs: 1 },
      { id: 'workspace-b', serverId: 'server-a', machineId: 'machine-b', rootPath: '/remote/b', createdAtMs: 1 },
      { id: 'workspace-c', serverId: 'server-a', machineId: 'machine-c', rootPath: '/remote/c', createdAtMs: 1 },
    ];
    const status = (relationshipId: string) => ({
      relationshipId, controllerMachineId: 'machine-a', state: 'watching' as const,
      alphaPath: hubRoot, betaPath: `/remote/${relationshipId}`,
      mode: 'keep_both_in_sync' as const,
      endpointStates: {
        alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
        beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
      },
      conflictCount: 1, lastCycleObservedAtMs: 1,
    });
    const approvals = new Map<string, Record<string, unknown>>();
    const applied: string[] = [];
    const adapter = {
      waitForChange: createMutagenChangeWaitBoundary().waitForChange,
      discoverCopyOnceRecoveries: vi.fn(async () => []),
      rehydrate: vi.fn(async () => []),
      ensure: vi.fn(async (definition: { relationshipId: string }) => status(definition.relationshipId)),
      copyOnce: vi.fn(async () => status('rel-ab')),
      get: vi.fn(async (id: string) => status(id)),
      list: vi.fn(async () => definitions.map((definition) => status(definition.relationshipId))),
      flush: vi.fn(async (id: string) => status(id)),
      pause: vi.fn(async (id: string) => ({ ...status(id), state: 'paused' as const })),
      resume: vi.fn(async (id: string) => status(id)),
      terminate: vi.fn(async () => undefined),
      listConflicts: vi.fn(async () => ({
        status: 'page' as const, relationshipId: 'rel-ab', totalCount: 1, nextCursor: null,
        conflicts: [{ relationshipId: 'rel-ab', path: 'src/index.ts', alpha: { kind: 'missing' as const }, beta: { kind: 'missing' as const } }],
      })),
      diagnoseSelection: vi.fn(async () => ({ status: 'included' as const })),
    };
    const controller = new WorkspaceSyncController({
      adapter,
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      localMachineId: 'machine-a', localServerId: 'server-a',
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(fixture, 'locks') }),
      resolveWorkspaceRef: (id) => refs.find((ref) => ref.id === id) ?? null,
      resolveAllRelationshipDefinitions: async () => definitions,
      prepareRelationshipTarget: async () => undefined,
      observeEntryAtTarget: async () => ({ kind: 'missing' as const }),
      stageConflictResolutionAtTarget: async ({ targetWorkspaceRefId }) => {
        if (targetWorkspaceRefId === 'workspace-b') {
          throw Object.assign(new Error('Target changed'), { code: 'conflict_changed' });
        }
      },
      applyStagedConflictResolutionAtTarget: async ({ targetWorkspaceRefId }) => {
        applied.push(targetWorkspaceRefId);
        return { status: 'installed' as const };
      },
      assertConflictResolutionAuthorized: async (receipt, input) => {
        const approval = approvals.get(receipt);
        if (approval?.status !== 'executing' || JSON.stringify(approval.actionArgs) !== JSON.stringify(input)) {
          throw Object.assign(new Error('Approval is stale'), { code: 'approval_stale' });
        }
      },
    });
    const handlers = new Map<string, (raw: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
    const registrar = {
      registerHandler: <TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) => {
        handlers.set(method, async (raw, context) => await handler(raw as TRequest, context));
      },
    } satisfies RpcHandlerRegistrar;
    const unsupported = async (): Promise<never> => { throw new Error('Unexpected controller operation'); };
    const service: MachineWorkspaceSyncRpcService = {
      controller, prepareBetween: unsupported,
      relationshipOwner: { setEnabled: unsupported, stop: unsupported, create: unsupported },
      readFileAtTarget: unsupported, observeEntryAtTarget: unsupported,
      preflightHandoffTargetReplacement: unsupported,
      prepareBootstrapAtTarget: unsupported, releaseBootstrapAtTarget: unsupported,
      inspectRetiredState: async () => ({ status: 'absent' }),
      assertConflictResolutionAuthorized: async (receipt, input) => {
        const approval = approvals.get(receipt);
        if (approval?.status !== 'executing' || JSON.stringify(approval.actionArgs) !== JSON.stringify(input)) {
          throw Object.assign(new Error('Approval is stale'), { code: 'approval_stale' });
        }
      },
    };
    registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: registrar, service });
    callMachineRpc.mockImplementation(async ({ machineId, method, request, signal }: {
      machineId: string; method: string; request: unknown; signal?: AbortSignal;
    }) => {
      expect(machineId).toBe('machine-a');
      const handler = handlers.get(method);
      if (!handler) throw new Error(`Controller RPC not registered: ${method}`);
      return await handler(request, { signal: signal ?? new AbortController().signal });
    });
    mockProjectRowReads(refs, definitions);
    mockControllerHostFacts();
    try {
      for (const definition of definitions) await controller.ensure(definition);
      const { executor } = createCliActionExecutorHarness({
        token: 'token', credentials: { token: 'token', encryption: null },
        serverId: 'server-a', serverIdentityId: 'server-a', serverHttpBaseUrl: 'https://server-a.example.test',
        sessionId: 'session-c', mode: 'plain', ctx: null,
        rawSession: { machineId: 'machine-a', path: '/c', metadata: {} },
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings }),
      }, {
        approvalsCreate: async ({ request }) => {
          approvals.set('approval-controller', request as unknown as Record<string, unknown>);
          return { artifactId: 'approval-controller' };
        },
        approvalsGet: async ({ artifactId }) => approvals.get(artifactId) as never,
        approvalsUpdate: async ({ artifactId, request }) => {
          approvals.set(artifactId, request as unknown as Record<string, unknown>);
          return { ok: true as const };
        },
        isApprovalExecutionOriginCurrent: async () => true,
      });
      const agent = createActionToolExecutorBridge({ surface: 'agent', executor, defaultSessionMachineId: 'machine-a' });
      const relationshipRead = await agent.executeActionByToolName('action_execute', {
        actionId: 'workspace.sync.relationships.list', input: { workspaceRefId: 'workspace-c' },
      }, 'session-c');
      expect(relationshipRead, JSON.stringify(relationshipRead)).toMatchObject({ ok: true, result: { controllerMachineId: 'machine-a', membership: { found: true } } });
      await expect(agent.executeActionByToolName('action_execute', {
        actionId: 'workspace.sync.conflicts.list', input: { relationshipId: 'rel-ab', controllerMachineId: 'machine-a', limit: 50 },
      }, 'session-c')).resolves.toMatchObject({ ok: true, result: { status: 'page', relationshipId: 'rel-ab' } });
      const inspection = await agent.executeActionByToolName('action_execute', {
        actionId: 'workspace.sync.conflict.inspect', input: { workspaceRefId: 'workspace-c', path: 'src/index.ts' },
      }, 'session-c');
      expect(inspection).toMatchObject({ ok: true, result: { controllerMachineId: 'machine-a', coverage: { complete: true } } });
      const input = {
        controllerMachineId: 'machine-a', hubWorkspaceRefId: 'workspace-a', path: 'src/index.ts',
        source: { workspaceRefId: 'workspace-c', expected: { kind: 'missing' as const } },
        targets: [
          { workspaceRefId: 'workspace-a', expected: { kind: 'missing' as const } },
          { workspaceRefId: 'workspace-b', expected: { kind: 'missing' as const } },
        ],
        relationshipIds: ['rel-ab', 'rel-ac'], strategy: 'use_source' as const,
      };
      const pending = await agent.executeActionByToolName('action_execute', {
        actionId: 'workspace.sync.conflict.resolve', input,
      }, 'session-c', { actionRequestId: 'agent-controller-request' });
      expect(pending, JSON.stringify(pending)).toMatchObject({
        ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-controller' },
      });
      expect(approvals.get('approval-controller')).toMatchObject({
        status: 'open',
        actionArgs: input,
        executionOriginV1: {
          surface: 'agent', authority: 'account_automation', serverId: 'server-a',
          sessionId: 'session-c', requestId: 'agent-controller-request',
        },
      });
      expect(applied).toEqual([]);
      await expect(agent.executeActionByToolName('action_execute', {
        actionId: 'approval.request.decide', input: { artifactId: 'approval-controller', decision: 'approve' },
      }, 'session-c')).resolves.toMatchObject({ ok: false });
      expect(applied).toEqual([]);
      await expect(executor.execute('approval.request.decide', {
        artifactId: 'approval-controller', decision: 'approve',
      }, { surface: 'ui', authority: 'present_user', serverId: 'server-a' })).resolves.toMatchObject({
        ok: true, result: { status: 'executed', execution: { ok: true, result: { endpoints: [
          { workspaceRefId: 'workspace-a', status: 'applied' },
          { workspaceRefId: 'workspace-b', status: 'changed' },
        ] } } },
      });
      expect(applied).toEqual(['workspace-a']);
      expect(callMachineRpc).toHaveBeenLastCalledWith(expect.objectContaining({
        machineId: 'machine-a', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE,
        request: { actionReceiptId: 'approval-controller', actionInput: input },
      }));
      await executor.execute('approval.request.decide', {
        artifactId: 'approval-controller', decision: 'approve',
      }, { surface: 'ui', authority: 'present_user', serverId: 'server-a' });
      expect(applied).toEqual(['workspace-a']);
      expect(callMachineRpc.mock.calls.map(([request]) => request.method)).toEqual([
        RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST,
        RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST,
        RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT,
        RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE,
      ]);
    } finally {
      await controller.shutdown();
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('routes an approved spoke request to its exact controller with the artifact receipt', async () => {
    const result = { endpoints: [{ workspaceRefId: 'workspace-b', status: 'applied' as const }] };
    callMachineRpc.mockResolvedValueOnce(result);
    const deps = createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null },
      serverId: 'server-a', serverIdentityId: 'server-a', serverHttpBaseUrl: 'https://server-a.example.test',
      sessionId: 'session-c', mode: 'plain', ctx: null,
      rawSession: { machineId: 'machine-a', path: '/c', metadata: {} },
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings }),
    });
    const input = {
      controllerMachineId: 'machine-a', hubWorkspaceRefId: 'workspace-a', path: 'src/index.ts',
      source: { workspaceRefId: 'workspace-c', expected: { kind: 'missing' as const } },
      targets: [{ workspaceRefId: 'workspace-b', expected: { kind: 'missing' as const } }],
      relationshipIds: ['rel-ab', 'rel-ac'], strategy: 'use_source' as const,
    };
    const signal = new AbortController().signal;
    await expect(deps.workspaceSyncConflictResolve?.({ actionReceiptId: 'approval-1', input, signal }))
      .resolves.toEqual(result);
    expect(callMachineRpc).toHaveBeenLastCalledWith(expect.objectContaining({
      machineId: 'machine-a', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE,
      request: { actionReceiptId: 'approval-1', actionInput: input }, signal,
    }));
  });

  it.each([
    { rpcCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, expected: { errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE } },
    { rpcCode: RPC_ERROR_CODES.METHOD_NOT_FOUND, expected: { errorCode: 'workspace_sync_update_required', effectAttempted: false } },
  ])('settles an approved workspace conflict resolution after $rpcCode', async ({ rpcCode, expected }) => {
    mockControllerHostFacts();
    const approvals = new Map<string, Record<string, unknown>>();
    const { executor } = createCliActionExecutorHarness({
      token: 'token', credentials: { token: 'token', encryption: null },
      serverId: 'server-a', serverIdentityId: 'server-a', serverHttpBaseUrl: 'https://server-a.example.test',
      sessionId: 'session-c', mode: 'plain', ctx: null,
      rawSession: { machineId: 'machine-a', path: '/c', metadata: {} },
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings }),
    }, {
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"workspace.sync.conflict.resolve": Object.keys(ActionSurfaceSchema.shape), "approval.request.decide": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }),
      approvalsCreate: async ({ request }) => {
        approvals.set('approval-old-controller', request as unknown as Record<string, unknown>);
        return { artifactId: 'approval-old-controller' };
      },
      approvalsGet: async ({ artifactId }) => approvals.get(artifactId) as never,
      approvalsUpdate: async ({ artifactId, request }) => {
        approvals.set(artifactId, request as unknown as Record<string, unknown>);
        return { ok: true as const };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const input = {
      controllerMachineId: 'machine-a', hubWorkspaceRefId: 'workspace-a', path: 'src/index.ts',
      source: { workspaceRefId: 'workspace-c', expected: { kind: 'missing' as const } },
      targets: [{ workspaceRefId: 'workspace-b', expected: { kind: 'missing' as const } }],
      relationshipIds: ['rel-ab', 'rel-ac'], strategy: 'use_source' as const,
    };
    const pending = await executor.execute('workspace.sync.conflict.resolve', input, {
      surface: 'agent', authority: 'account_automation', serverId: 'server-a',
      defaultSessionId: 'session-c', defaultSessionMachineId: 'machine-a', actionRequestId: 'agent-old-controller',
    });
    expect(pending, JSON.stringify(pending)).toMatchObject({ ok: true, result: { artifactId: 'approval-old-controller' } });
    expect(callMachineRpc).not.toHaveBeenCalled();
    callMachineRpc.mockRejectedValueOnce(createRpcCallError({ error: 'Controller method unavailable', errorCode: rpcCode }));
    await expect(executor.execute('approval.request.decide', {
      artifactId: 'approval-old-controller', decision: 'approve',
    }, { surface: 'ui', authority: 'present_user', serverId: 'server-a' })).resolves.toMatchObject({
      ok: true,
      result: { status: 'failed', execution: { ok: false, ...expected } },
    });
    expect(callMachineRpc).toHaveBeenCalledTimes(1);
    expect(callMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-a', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE,
      request: { actionReceiptId: 'approval-old-controller', actionInput: input },
    }));
  });

  it('keeps a spoke Agent request deferred until a human approves and returns the controller partial result once', async () => {
    const input = {
      controllerMachineId: 'machine-a', hubWorkspaceRefId: 'workspace-a', path: 'src/index.ts',
      source: { workspaceRefId: 'workspace-c', expected: { kind: 'missing' as const } },
      targets: [
        { workspaceRefId: 'workspace-a', expected: { kind: 'missing' as const } },
        { workspaceRefId: 'workspace-b', expected: { kind: 'missing' as const } },
      ],
      relationshipIds: ['rel-ab', 'rel-ac'], strategy: 'use_source' as const,
    };
    const partial = { endpoints: [
      { workspaceRefId: 'workspace-a', status: 'applied' as const },
      { workspaceRefId: 'workspace-b', status: 'changed' as const },
    ] };
    const readHostFacts = mockControllerHostFacts();
    const approvals = new Map<string, Record<string, unknown>>();
    callMachineRpc.mockResolvedValueOnce(partial);
    const { executor } = createCliActionExecutorHarness({
      token: 'token', credentials: { token: 'token', encryption: null },
      serverId: 'server-a', serverIdentityId: 'server-a', serverHttpBaseUrl: 'https://server-a.example.test',
      sessionId: 'session-c', mode: 'plain', ctx: null,
      rawSession: { machineId: 'machine-a', path: '/c', metadata: {} },
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings }),
    }, {
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"workspace.sync.conflict.resolve": Object.keys(ActionSurfaceSchema.shape), "approval.request.decide": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }),
      approvalsCreate: async ({ request }) => {
        approvals.set('approval-spoke', request as unknown as Record<string, unknown>);
        return { artifactId: 'approval-spoke' };
      },
      approvalsGet: async ({ artifactId }) => approvals.get(artifactId) as never,
      approvalsUpdate: async ({ artifactId, request }) => {
        approvals.set(artifactId, request as unknown as Record<string, unknown>);
        return { ok: true as const };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const agent = createActionToolExecutorBridge({ surface: 'agent', executor, defaultSessionMachineId: 'machine-a' });
    readHostFacts.mockRejectedValueOnce(new Error('Home Machine inventory unavailable'));
    await expect(agent.executeActionByToolName('action_execute', {
      actionId: 'workspace.sync.conflict.resolve', input,
    }, 'session-c', { actionRequestId: 'agent-inventory-unavailable' })).resolves.toMatchObject({
      ok: false, errorCode: 'machine_inventory_unavailable',
    });
    expect(approvals.size).toBe(0);
    expect(callMachineRpc).not.toHaveBeenCalled();

    const pending = await agent.executeActionByToolName('action_execute', {
      actionId: 'workspace.sync.conflict.resolve', input,
    }, 'session-c', { actionRequestId: 'agent-request-1' });
    expect(pending, JSON.stringify(pending)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created', artifactId: 'approval-spoke' },
    });
    expect(callMachineRpc).not.toHaveBeenCalled();
    await expect(agent.executeActionByToolName('action_execute', {
      actionId: 'approval.request.decide', input: { artifactId: 'approval-spoke', decision: 'approve' },
    }, 'session-c')).resolves.toMatchObject({ ok: false });
    expect(callMachineRpc).not.toHaveBeenCalled();
    await expect(executor.execute('approval.request.decide', {
      artifactId: 'approval-spoke', decision: 'approve',
    }, { surface: 'ui', authority: 'present_user', serverId: 'server-a' })).resolves.toMatchObject({
      ok: true, result: { status: 'executed', execution: { ok: true, result: partial } },
    });
    expect(callMachineRpc).toHaveBeenCalledTimes(1);
    expect(callMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-a', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE,
      request: { actionReceiptId: 'approval-spoke', actionInput: input },
    }));
    await executor.execute('approval.request.decide', {
      artifactId: 'approval-spoke', decision: 'approve',
    }, { surface: 'ui', authority: 'present_user', serverId: 'server-a' });
    expect(callMachineRpc).toHaveBeenCalledTimes(1);
  });
});

// HTTP authentication is outside the real Session creation/settlement path.
vi.mock('@/auth/validateStoredAuthTokenAgainstActiveServer', () => ({
  validateStoredAuthTokenAgainstActiveServer,
}));

vi.mock('@/session/services/sendSessionMessage', () => ({
  sendSessionMessage,
}));

vi.mock('@/session/services/listSessions', () => ({
  listSessions,
}));

vi.mock('@/session/services/setSessionModel', () => ({
  setSessionModel,
}));

vi.mock('@/session/actions/approvals/artifactStore', () => ({
  createCliApprovalsArtifactStore,
}));

vi.mock('@/session/services/resolveSessionTransportContext', () => ({
  resolveSessionTransportContext,
}));

vi.mock('@/session/services/executionRuns', async () => {
  const actual = await vi.importActual<any>('@/session/services/executionRuns');
  return {
    ...actual,
    listExecutionRuns,
    executeExecutionRunAction,
  };
});

vi.mock('@/session/transport/rpc/sessionRpc', () => ({
  callSessionRpc,
}));

vi.mock('@/session/transport/rpc/machineRpc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(),
  callExactMachineRpc,
  callMachineRpc,
}));

vi.mock('@/session/goalControls/sessionGoalControlRouter', () => ({
  routeSessionGoalControl,
}));

vi.mock('@/session/catalogControls/sessionCatalogControlRouter', () => ({
  routeSessionCatalogControl,
}));

vi.mock('@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryControlRouter', () => ({
  routeSessionUsageLimitRecoveryCheckNow,
  routeSessionUsageLimitRecoveryWaitResumeCancel,
  routeSessionUsageLimitRecoveryWaitResumeEnable,
}));

vi.mock('@/persistence', async () => {
  const actual = await vi.importActual<any>('@/persistence');
  return {
    ...actual,
    readSettings,
  };
});

vi.mock('@/daemon/machine/metadata', () => ({
  getPreferredHostName,
}));

vi.mock('@/session/subagents/hostSubagentStore', async () => {
  const actual = await vi.importActual<any>('@/session/subagents/hostSubagentStore');
  return {
    ...actual,
    hostSubagentStore,
  };
});

vi.mock('@/agent/runtime/bridges/session/SessionHostBridge', () => ({
  getSessionHostBridge: () => ({
    emitLifecycleHookEvent: emitSessionLifecycleHookEvent,
  }),
}));

vi.mock('@/plugins/runtime/lifecycle/permissions/pluginPermissionGrantActionExecutor', () => ({
  createPluginPermissionGrantActionExecutor,
}));

vi.mock('@/agent/reviews/comments/executor', () => ({
  createCliReviewCommentActionExecutorFromCredentials,
}));

vi.mock('@/agent/catalog/snapshot', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/agent/catalog/snapshot')>(),
  readAgentCatalogSnapshot,
}));

import {
  createCliActionDeps as createProductionCliActionDeps,
  projectSessionInitialAccessEnvelopeHostErrorResult,
} from './createCliActionDeps';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { readSessionInitialAccessServerError, SessionInitialAccessEnvelopeHostError } from '@/api/session/sessionCreationInitialAccess';
import { readSessionCreationTerminalSpawnErrorDetail } from '@/api/session/sessionCreationTerminalSpawnErrorDetail';
import { buildSessionCreationTerminalSpawnErrorResult } from '@/daemon/sessions/onHappySessionWebhook';
import { completeSpawnActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import {
  registerCurrentSessionUiBinding,
  type CurrentSessionCapabilityBinding,
} from '@/session/presentation/currentSessionUiBindings';
import { createHostSubagentStore } from '@/session/subagents/hostSubagentStore';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

// These composition tests start after the host has admitted Account custody.
// Keep its real invocation holder and catalog readers, with schema-built input;
// No test here selects a Connected Purpose; Account acquisition has its own suites.
function createCliActionDeps(params: Parameters<typeof createProductionCliActionDeps>[0]) {
  if (!params.credentials || params.savedSecretOperationContext) return withReadinessActions(createProductionCliActionDeps(params));
  const active = getActiveAccountSettingsSnapshot();
  const scopeKey = resolveAccountSettingsScopeKey(params.credentials);
  const retained = active?.scopeKey === scopeKey ? active : null;
  return withReadinessActions(createProductionCliActionDeps({
    ...params,
    savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({
      credentials: params.credentials,
      serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
      isCurrent: async () => true,
      snapshot: {
        source: 'network', settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
        ...retained,
        settings: params.actionsSettingsProvider?.getAccountSettings?.() ?? retained?.settings ?? AccountSettingsSchema.parse({}),
        scopeKey,
        connectedPurposeCatalog: retained?.connectedPurposeCatalog ?? {
          status: 'ready', revision: 1,
          record: { key: 'purposes', value: ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: [] }) },
        },
      },
    }),
  }));
}

// These Machines report runnable Codex and Claude CLIs over the network boundary. The
// inventory projection, readiness decision and Action execution stay real.
async function readyMachineRpc({ method }: Readonly<{ method: string }>) {
  if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
    return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
      v: 2, generation: 1, familiesById: {}, agentsById: Object.fromEntries(['codex', 'claude'].map(agentId => [agentId, { id: agentId, title: agentId, capabilities: {
        sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
      } }])),
    } });
  }
  if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: Object.fromEntries(['codex', 'claude'].map(agentId => [`cli.${agentId}`, { ok: true, checkedAt: 1, data: {
    installed: true, version: '1.2.3', latestVersion: null, update: { supported: false, command: null },
    signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
    install: { available: false, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
  } }])) };
  throw new Error(`Unexpected Machine RPC ${method}`);
}

function mockPreparedMachineRpc(value: unknown) {
  const prepared = SessionCreationTargetPreparationResultV1Schema.parse(value);
  callExactMachineRpc.mockImplementation(async request =>
    request.method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT
      || request.method === RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE ? prepared : readyMachineRpc(request));
}

function withReadinessActions(deps: ReturnType<typeof createProductionCliActionDeps>) {
  const executor = createActionExecutor(deps);
  return { ...deps, sessionSpawnNew: (input: Parameters<typeof deps.sessionSpawnNew>[0], continuation?: Parameters<typeof deps.sessionSpawnNew>[1]) =>
    deps.sessionSpawnNew({ ...input, invokeAgentReadinessAction: input.invokeAgentReadinessAction
      ?? ((actionId, actionInput) => executor.execute(actionId, actionInput, { surface: 'cli' })) }, continuation) };
}

type MediatedPermissionResponse = Awaited<ReturnType<
  NonNullable<CurrentSessionCapabilityBinding['permissionHandler']>['respondToMediatedPendingPermission']
>>;

/** No external-Action authorization: these Action reads carry the daemon credential. */
const actionContext: ActionExecutorContext = {};

describe('createCliActionDeps hook dispatch', () => {
  it('keeps a prepared exchange revision through the real Action and HTTP transport without refreshing stale replay', async () => {
    const transport = await vi.importActual<typeof import('@/session/services/resolveSessionTransportContext')>(
      '@/session/services/resolveSessionTransportContext');
    resolveSessionTransportContext.mockImplementation(transport.resolveSessionTransportContext);
    const sessionId = 'c123456789012345678901234';
    const originInputLocalId = 'human/request 1';
    const home = 'https://home-a.example.test';
    const exchangePath = `/v2/sessions/${sessionId}/exchanges/${encodeURIComponent(originInputLocalId)}`;
    let readRevision = 'session-message-row-revision:v1:0';
    const requests: Array<{ method: 'GET' | 'POST'; path: string; body?: unknown }> = [];
    // HTTP is the only replacement on this path: target resolution, schemas,
    // revision preparation, invocation and control transport all remain real.
    vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      const path = new URL(url).pathname;
      expect(url.startsWith(home)).toBe(true);
      expect(options?.headers).toMatchObject({ Authorization: 'Bearer token' });
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      }
      if (path === `/v2/sessions/${sessionId}`) {
        return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId,
          encryptionMode: 'plain', metadata: '{}', metadataLayoutVersion: 0, ownerMetadata: null }) } };
      }
      if (path === exchangePath) {
        requests.push({ method: 'GET', path });
        return { status: 200, data: { state: { v: 1, observedStarts: 5, pauseAtStarts: null,
          stopped: false, afterTurns: 5 }, observedRevision: readRevision } };
      }
      throw new Error(`Unexpected exchange composition GET ${path}`);
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      expect(url).toBe(`${home}${exchangePath}`);
      expect(options?.headers).toMatchObject({ Authorization: 'Bearer token' });
      requests.push({ method: 'POST', path: exchangePath, body });
      return { status: 409, data: { error: 'conflict' } };
    });
    const executor = createActionExecutor(createCliActionDeps({ token: 'token',
      credentials: { token: 'token', encryption: null }, sessionId, mode: 'plain', ctx: null,
      serverId: 'home-a', serverHttpBaseUrl: home,
    }));
    const context = { surface: 'ui', authority: 'present_user', bypassApprovals: true,
      serverId: 'home-a' } as const;
    const input = { sessionId, originInputLocalId, decision: 'continue_more' };
    const prepared = await executor.prepare('session.exchange.control', input, context);
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error('Expected a prepared exchange control');
    readRevision = 'session-message-row-revision:v1:2';
    expect(await prepared.invocation.run()).toMatchObject({ ok: false, errorCode: 'exchange_revision_conflict' });
    expect(await prepared.invocation.run()).toMatchObject({ ok: false, errorCode: 'exchange_revision_conflict' });
    expect(await executor.execute('session.exchange.control', { ...input,
      observedRevision: 'session-message-row-revision:v1:0' }, context))
      .toMatchObject({ ok: false, errorCode: 'exchange_revision_conflict' });
    expect(requests).toEqual([
      { method: 'GET', path: exchangePath },
      ...[0, 1].map(() => ({ method: 'POST', path: exchangePath,
        body: { control: 'continue_more_10', observedRevision: 'session-message-row-revision:v1:0' } })),
    ]);
    post.mockResolvedValueOnce({ status: 200, data: { state: { v: 1, observedStarts: 10,
      pauseAtStarts: 20, stopped: false, afterTurns: 5 }, observedRevision: 'session-message-row-revision:v1:3' } });
    expect(await executor.execute('session.exchange.control', input, context)).toMatchObject({ ok: true,
      result: { state: { observedStarts: 10, pauseAtStarts: 20 } } });
    expect(requests.filter(request => request.method === 'GET')).toHaveLength(2);
    expect(post).toHaveBeenLastCalledWith(`${home}${exchangePath}`,
      { control: 'continue_more_10', observedRevision: 'session-message-row-revision:v1:2' }, expect.anything());
  });

  it('keeps non-Undo guard Actions on exact Machine transport when a target-local Undo port is installed', async () => {
    const credentials = { token: 'token', encryption: null };
    const realApprovals = await vi.importActual<typeof import('@/session/actions/approvals/artifactStore')>('@/session/actions/approvals/artifactStore');
    createCliApprovalsArtifactStore.mockReturnValue(realApprovals.createCliApprovalsArtifactStore({ credentials }));
    const deps = createCliActionDeps({ token: 'token', credentials, sessionId: 'cli-global', mode: 'plain', ctx: null,
      serverId: 'home-a', serverHttpBaseUrl: 'https://home-a.example.test',
      // Receiving daemon process is the boundary; non-Undo Actions must not enter its private Undo port.
      machineGuardAction: async () => { throw new Error('Only Undo may enter the target-local restoration port'); } });
    const executor = createActionExecutor({ ...deps, actionAutomations: createEmptyActionAutomationPort() });
    callExactMachineRpc.mockResolvedValue({ status: 'not_pending' });
    expect(await executor.execute('machines.guard.idleStop.keepRunning', { machineId: 'machine-1', sessionId: 'session-1' },
      { surface: 'cli', serverId: 'home-a' })).toEqual({ ok: true, result: { status: 'not_pending' } });
    expect(callExactMachineRpc).toHaveBeenLastCalledWith(expect.objectContaining({ credentials, machineId: 'machine-1',
      method: 'machines.guard.idleStop.keepRunning', request: { serverId: 'home-a', machineId: 'machine-1', sessionId: 'session-1' } }));
    const activity = { entries: [], counts: { stopped: 0, cleanedUp: 0, needsLook: 0, others: 0 }, asOf: 1 };
    callExactMachineRpc.mockResolvedValue(activity);
    expect(await executor.execute('machines.guard.activity.list', { machineId: 'machine-1', range: 'today' },
      { surface: 'cli', serverId: 'home-a' })).toEqual({ ok: true, result: activity });
    callExactMachineRpc.mockResolvedValue({ status: 'kept', secret: 'private' });
    expect(await executor.execute('machines.guard.idleStop.keepRunning', { machineId: 'machine-1', sessionId: 'session-1' },
      { surface: 'cli', serverId: 'home-a' })).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
    expect(callMachineRpc).not.toHaveBeenCalled();
  });

  it('returns resource reads from the exact Machine in the captured Home without a Session', async () => {
    const credentials = { token: 'token', encryption: null };
    const realApprovals = await vi.importActual<typeof import('@/session/actions/approvals/artifactStore')>('@/session/actions/approvals/artifactStore');
    createCliApprovalsArtifactStore.mockReturnValue(realApprovals.createCliApprovalsArtifactStore({ credentials }));
    const deps = createCliActionDeps({ token: 'token', credentials, sessionId: 'cli-global', mode: 'plain', ctx: null,
      serverId: 'home-a', serverHttpBaseUrl: 'https://home-a.example.test' });
    const executor = createActionExecutor(deps);
    const snapshot = { state: 'reporting', sample: null, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
    const history = { range: '7d', bucketMs: 1_800_000, points: [], today: { rxBytes: 0, txBytes: 0 } };
    callExactMachineRpc.mockImplementation(async ({ method }) => {
      expect(resolveServerHttpBaseUrl()).toBe('https://home-a.example.test');
      return method === RPC_METHODS.MACHINES_VITALS_GET ? snapshot : history;
    });
    for (const [actionId, input, result] of [
      ['machines.vitals.get', { machineId: 'machine-1', view: 'overview' }, snapshot],
      ['machines.vitals.history.get', { machineId: 'machine-1', range: '7d' }, history],
    ] as const) {
      expect(await executor.execute(actionId, input, { surface: 'cli', serverId: 'home-a' })).toEqual({ ok: true, result });
      expect(callExactMachineRpc).toHaveBeenLastCalledWith(expect.objectContaining({
        credentials, machineId: 'machine-1', method: actionId, request: { ...input, serverId: 'home-a' },
      }));
    }
    expect(callMachineRpc).not.toHaveBeenCalled();
  });

  it('answers detached requests on the exact machine and preserves stale-request refusal', async () => {
    const credentials = { token: 'token', encryption: null };
    const deps = createCliActionDeps({ token: 'token', credentials,
      sessionId: 'cli-global', mode: 'plain', ctx: null,
      serverId: 'home-a', serverHttpBaseUrl: 'https://home-a.example.test',
    });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"execution.run.permission.respond": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...deps,
      actionAutomations: createEmptyActionAutomationPort() });
    const signal = new AbortController().signal;
    const request = { runId: 'run-1', requestId: 'request-1', approved: false };
    callExactMachineRpc.mockResolvedValue({ ok: false, errorCode: 'permission_request_not_found', error: 'Not found' });
    expect(await executor.execute('execution.run.permission.respond', request, {
      surface: 'cli', authority: 'present_user', serverId: 'home-a', executionRunTargetMachineId: 'machine-1', signal,
    })).toEqual({ ok: false, errorCode: 'permission_request_not_found', error: 'Not found' });
    expect(callExactMachineRpc).toHaveBeenCalledWith({
      credentials, machineId: 'machine-1', method: RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND,
      request, signal, serverUrl: 'https://home-a.example.test',
    });
    expect(callMachineRpc).not.toHaveBeenCalled();
  });
  it('refuses a detached response whose Home differs from the captured credential scope', async () => {
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'home-a',
      serverHttpBaseUrl: 'https://home-a.example.test',
    });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"execution.run.permission.respond": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...deps });
    callExactMachineRpc.mockResolvedValue({ ok: true });

    expect(await executor.execute('execution.run.permission.respond', {
      runId: 'run-1', requestId: 'request-1', approved: true,
    }, { surface: 'cli', authority: 'present_user', serverId: 'home-b', executionRunTargetMachineId: 'machine-1' }))
      .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
    expect(callExactMachineRpc).not.toHaveBeenCalled();
  });
  it('refuses autonomous remote role edits and report copies without a trusted RPC origin', async () => {
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      sessionId: 'lead', mode: 'plain', ctx: null,
    });
    for (const request of [
      { actionId: 'session.notes.set' as const, input: { sessionId: 'child', notes: 'Coordinate' } },
      { actionId: 'session.roles.apply_to_reports' as const, input: { sessionId: 'lead' } },
    ]) {
      await expect(deps.roleActionExecute!({ ...request, context: { authority: 'account_automation', surface: 'agent' } }))
        .rejects.toMatchObject({ rpcErrorCode: 'role_rpc_origin_unavailable' });
    }
  });

  it('refuses role forwarding when captured led-session membership cannot be revalidated', async () => {
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      sessionId: 'lead', mode: 'plain', ctx: null,
      getCurrentSessionMetadata: () => ({ machineId: 'machine-1', path: '/repo' }),
    });
    const executor = createActionExecutor(deps);
    const context: ActionExecutorContext = {
      authority: 'account_automation', surface: 'agent', defaultSessionId: 'lead', workspaceWrites: 'allow',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
        'session.role.set': ['agent'], 'session.roles.override.set': ['agent'],
      } }),
      agentStartContext: { caller: { kind: 'session', sessionId: 'lead', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-1', directory: '/repo' }, ledSubtreeSessionIds: ['child'],
        workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'default' },
    };
    for (const request of [
      { actionId: 'session.role.set' as const, input: { sessionId: 'child', roleId: 'builder' } },
      { actionId: 'session.roles.override.set' as const, input: { sessionId: 'child', roleId: 'builder', workspaceWrites: 'deny' as const } },
    ]) {
      // A captured subtree is not continuing authority. Without a current
      // membership read, admission refuses before the RPC-origin boundary.
      expect(await executor.execute(request.actionId, request.input, context))
        .toMatchObject({ ok: false, errorCode: 'subtree_denied' });
      expect(await executor.execute(request.actionId, { ...request.input, sessionId: 'unrelated' }, context))
        .toMatchObject({ ok: false, errorCode: 'subtree_denied' });
    }
    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  beforeEach(async () => {
    createSpawnedSession.mockReset();
    lookupSessionsByTags.mockReset();
    validateStoredAuthTokenAgainstActiveServer.mockReset();
    sendSessionMessage.mockReset();
    createCliApprovalsArtifactStore.mockReset();
    const approvals = await vi.importActual<typeof import('./approvals/artifactStore')>('./approvals/artifactStore');
    createCliApprovalsArtifactStore.mockImplementation(approvals.createCliApprovalsArtifactStore);
    emitSessionLifecycleHookEvent.mockReset();
    resolveSessionTransportContext.mockReset();
    listExecutionRuns.mockReset();
    executeExecutionRunAction.mockReset();
    callSessionRpc.mockReset();
    callMachineRpc.mockReset();
    callMachineRpc.mockImplementation(readyMachineRpc);
    listSessions.mockReset();
    readAgentCatalogSnapshot.mockReset();
    const catalog = await vi.importActual<typeof import('@/agent/catalog/snapshot')>('@/agent/catalog/snapshot');
    readAgentCatalogSnapshot.mockImplementation(catalog.readAgentCatalogSnapshot);
    machineOperationProtocolCapabilities = {
      capabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({ sessionSpawn: { protocolVersions: [1] } }),
      revision: 1,
    };
    routeSessionGoalControl.mockReset();
    routeSessionCatalogControl.mockReset();
    routeSessionUsageLimitRecoveryCheckNow.mockReset();
    routeSessionUsageLimitRecoveryWaitResumeCancel.mockReset();
    routeSessionUsageLimitRecoveryWaitResumeEnable.mockReset();
    getPreferredHostName.mockReset();
    setSessionModel.mockReset();
    createPluginPermissionGrantActionExecutor.mockReset();
    createCliReviewCommentActionExecutorFromCredentials.mockReset();
    fetchSessionByIdCompat.mockReset();
    resolveReplaySeedDraft.mockReset();
    await updateMachineRegistration(() => ({ machineId: 'local-machine' }));
    getPreferredHostName.mockResolvedValue('local-machine.local');
    hostSubagentStore.list.mockReset();
    hostSubagentStore.get.mockReset();
    hostSubagentStore.watch.mockReset();
    hostSubagentStore.upsert.mockReset();
    hostSubagentStore.updateStatus.mockReset();
    hostSubagentStore.complete.mockReset();
  });

  it.each(['orchestrator', 'payments-reviewer'])('preserves root spawn role %s through real native creation dispatch', async roleId => {
    const credentials = { token: 'token', encryption: null, credentialProvenance: 'stored_session' } as const;
    const accountSettings = AccountSettingsSchema.parse({});
    resetActiveAccountSettingsSnapshotForTests();
    setActiveAccountSettingsSnapshot({ scopeKey: resolveAccountSettingsScopeKey(credentials), source: 'network',
      settings: accountSettings, rawSettings: {}, settingsVersion: 1, settingsSecretsReadKeys: [], loadedAtMs: 1,
      promptLibraryCatalog: { status: 'ready', rows: [{ revision: 1, record: { key: 'role-overrides', value: { v: 1, overrides: {
        [roleId]: { roleId, instructionsOverride: roleInstructionsFromTextV1('Account-specific instructions.') },
      } } } }], tombstones: [], diagnostics: [] } });
    const realApprovals = await vi.importActual<typeof import('@/session/actions/approvals/artifactStore')>('@/session/actions/approvals/artifactStore');
    createCliApprovalsArtifactStore.mockImplementation(realApprovals.createCliApprovalsArtifactStore);
    const realCatalog = await vi.importActual<typeof import('@/agent/catalog/snapshot')>('@/agent/catalog/snapshot');
    readAgentCatalogSnapshot.mockImplementation(realCatalog.readAgentCatalogSnapshot);
    const realCreation = await vi.importActual<typeof import('@/session/services/createSpawnedSession')>('@/session/services/createSpawnedSession');
    createSpawnedSession.mockImplementation(realCreation.createSpawnedSession);
    lookupSessionsByTags.mockResolvedValue({ state: 'available', tags: [], sessions: [] });
    validateStoredAuthTokenAgainstActiveServer.mockResolvedValue({ state: 'valid', httpStatus: 200 });
    // A Session start admits only a Role that runs as a Session.
    const userRole = { ...BUILT_IN_ROLES_V1.reviewer, name: 'Payments reviewer', instructions: 'Review payment retry safety.',
      runsAs: { kind: 'session' } };
    const stored = { artifactId: 'payments-reviewer', header: { kind: 'role.v1' }, body: JSON.stringify(userRole),
      revision: { headerVersion: 1, bodyVersion: 1 }, ownerAccountId: 'account', access: 'owner' as const };
    // Artifact storage and native process launch are system boundaries. Source
    // classification, role resolution, Action and creation settlement stay real.
    const readRoleSources = createRoleSourceReaderV1({ accountId: 'account', artifactStore: {
      list: async () => ({ items: [{ ...stored, headerVersion: 1, bodyVersion: 1, updatedAt: 1 }] }),
      read: async id => id === stored.artifactId ? stored : null,
    } });
    const spawn = vi.fn<DirectSpawnedSessionTransport['spawn']>(async () => ({ type: 'error' as const, errorCode: 'agent_cli_missing', errorMessage: 'Agent setup required.', agentId: 'codex' }));
    const settingsProvider = createActionSettingsProvider({ accountSettings });
    const deps = createCliActionDeps({ token: 'token', credentials,
      sessionId: '', mode: 'plain', ctx: null, readRoleSources,
      actionsSettingsProvider: settingsProvider,
      sessionSpawnDirectTargetTransport: { machineId: 'machine-1',
        prepare: async () => ({ ok: true, directory: '/repo', directoryKind: 'path', directoryCreationRequired: false, checkout: null }),
        spawnedSession: { spawn, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
      },
    });
    const executor = createActionExecutor({ ...deps, actionAutomations: createEmptyActionAutomationPort('account') });
    const result = await executor.execute('session.spawn_new', {
      creationKey: `root-${roleId}`, executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-1' },
      directory: { kind: 'path', path: '/repo' }, organizationPlacement: { sectionId: null, tagIds: [] },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      connectedServices: { v: 2, bindingsByServiceId: {} }, roleId,
    }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } });
    expect(result).toEqual({ ok: false, errorCode: 'agent_cli_missing', error: 'agent_cli_missing',
      details: { type: 'error', code: 'agent_cli_missing', retryable: false, agentId: 'codex' },
    });
    expect(spawn.mock.calls[0]?.[0]).toMatchObject({ initialSessionRolesV1: {
      roleId, overrides: {}, notes: '', sessionRoles: {
        [roleId]: { roleId, instructions: roleInstructionsFromTextV1('Account-specific instructions.') },
        builder: { roleId: 'builder' }, 'payments-reviewer': { roleId: 'payments-reviewer', name: 'Payments reviewer' },
      },
    } });
    expect(spawn.mock.calls[0]?.[0].initialSessionRolesV1).not.toHaveProperty('inheritedFrom');
    resetActiveAccountSettingsSnapshotForTests();
  });

  it('creates a Role-selected Session after resolving a legacy unhinted Role under partial classification', async () => {
    const accountId = 'legacy-role-owner';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' } as const;
    const accountSettings = AccountSettingsSchema.parse({});
    resetActiveAccountSettingsSnapshotForTests();
    setActiveAccountSettingsSnapshot({ scopeKey: resolveAccountSettingsScopeKey(credentials), source: 'network',
      settings: accountSettings, rawSettings: {}, settingsVersion: 1, settingsSecretsReadKeys: [], loadedAtMs: 1,
      promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
    const realCreation = await vi.importActual<typeof import('@/session/services/createSpawnedSession')>('@/session/services/createSpawnedSession');
    createSpawnedSession.mockImplementation(realCreation.createSpawnedSession);
    lookupSessionsByTags.mockResolvedValue({ state: 'available', tags: [], sessions: [] });
    validateStoredAuthTokenAgainstActiveServer.mockResolvedValue({ state: 'valid', httpStatus: 200 });
    const roleId = 'legacy-payments-reviewer';
    const role = { ...BUILT_IN_ROLES_V1.reviewer, name: 'Legacy payments reviewer', instructions: 'Review payment retry safety.',
      runsAs: { kind: 'session' } };
    const stored = { id: roleId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      header: encodePlainArtifactStoredContent({ kind: 'role.v1', title: role.name }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(role) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const { body: _body, ...legacyHeader } = stored;
    const classification = { status: 'partial', unclassifiedCount: 1, reason: 'unclassified_legacy_rows' };
    const headerQueries: string[] = [];
    const bodyReads: string[][] = [];
    let roleReads = 0;
    // HTTP and the native launch/socket are the replaced system boundaries.
    // Artifact selection, Role resolution, Action and creation settlement stay real.
    const defaultGet = vi.mocked(axios.get).getMockImplementation()!;
    const get = vi.spyOn(axios, 'get').mockImplementation(async (input, options) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.pathname === '/v1/artifacts') {
        headerQueries.push(url.searchParams.get('unclassified') ?? 'indexed');
        return { status: 200, data: { items: url.searchParams.has('unclassified') ? [legacyHeader] : [],
          hasUnclassified: true, coverage: classification } };
      }
      // Start admission opens the selected Role by id; the id read needs no classification.
      if (url.pathname === `/v1/artifacts/${roleId}`) { roleReads += 1; return { status: 200, data: stored }; }
      if (url.pathname === '/v2/sessions/legacy-role-session') throw new Error('Session visibility is not available yet');
      if (url.pathname.startsWith('/v1/machines/')) return defaultGet(input, options);
      throw new Error(`Unexpected legacy Role GET ${url.pathname}`);
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (input, body) => {
      const url = new URL(String(input));
      if (url.pathname !== '/v1/artifacts/read') throw new Error(`Unexpected legacy Role POST ${url.pathname}`);
      const ids = ArtifactReadBatchInputV1Schema.parse(body).artifactIds;
      bodyReads.push(ids);
      return { status: 200, data: ArtifactReadBatchResponseV1Schema.parse({ items: [
        { artifactId: roleId, ok: true, artifact: stored, recipientCensus: null },
      ] }) };
    });
    const socket = vi.spyOn(sessionSocketTransport, 'openSessionEventSource').mockReturnValue({
      currentRevision: () => 0, waitForChange: async () => false, close: async () => {}, setWatch: () => {}, setHandlers: () => {},
    });
    const spawn = vi.fn<DirectSpawnedSessionTransport['spawn']>(async () => ({ type: 'success', sessionId: 'legacy-role-session',
      sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } }));
    try {
      const settingsProvider = createActionSettingsProvider({ accountSettings });
      const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
        readRoleSources: createRoleSourceReaderV1({ accountId, artifactStore: createCredentialedAccountArtifactStore(credentials) }),
        actionsSettingsProvider: { ...settingsProvider, getAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }) },
        sessionSpawnDirectTargetTransport: { machineId: 'machine-1',
          prepare: async () => ({ ok: true, directory: '/repo', directoryKind: 'path', directoryCreationRequired: false, checkout: null }),
          spawnedSession: { spawn, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) } } });
      const result = await createActionExecutor(deps).execute('session.spawn_new', {
        creationKey: 'legacy-role-spawn', executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-1' },
        directory: { kind: 'path', path: '/repo' }, organizationPlacement: { sectionId: null, tagIds: [] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        connectedServices: { v: 2, bindingsByServiceId: {} }, roleId,
      }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', disposition: 'created', sessionId: 'legacy-role-session' } });
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(spawn.mock.calls[0]?.[0]).toMatchObject({ initialSessionRolesV1: { roleId, sessionRoles: {
        [roleId]: { roleId, instructions: roleInstructionsFromTextV1(role.instructions) },
      } } });
      expect(headerQueries).toEqual(['indexed', 'true']);
      expect(bodyReads).toEqual([[roleId]]);
      expect(roleReads).toBe(1);
      expect(post).toHaveBeenCalledTimes(1);
    } finally { get.mockRestore(); post.mockRestore(); socket.mockRestore(); resetActiveAccountSettingsSnapshotForTests(); }
  });

  it('sends the approved Profile version to the launching Machine and returns its refusal', async () => {
    const realCatalog = await vi.importActual<typeof import('@/agent/catalog/snapshot')>('@/agent/catalog/snapshot');
    readAgentCatalogSnapshot.mockImplementation(realCatalog.readAgentCatalogSnapshot);
    const realCreation = await vi.importActual<typeof import('@/session/services/createSpawnedSession')>('@/session/services/createSpawnedSession');
    createSpawnedSession.mockImplementation(realCreation.createSpawnedSession);
    lookupSessionsByTags.mockResolvedValue({ state: 'available', tags: [], sessions: [] });
    validateStoredAuthTokenAgainstActiveServer.mockResolvedValue({ state: 'valid', httpStatus: 200 });
    const launchError = { kind: 'launch_error' as const, code: 'profile_launch_unavailable',
      message: "Launch profile 'work' changed after selection",
      profileRefusal: { profileId: 'work', reason: 'profile_changed' as const } };
    // The other Machine's daemon is the boundary: it read a newer Profile than the one approved.
    const spawn = vi.fn<DirectSpawnedSessionTransport['spawn']>(async () => ({ type: 'error', errorCode: 'INVALID_REQUEST',
      errorMessage: launchError.message, errorDetail: launchError }));
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      sessionId: 'sess-parent', mode: 'plain', ctx: null,
      sessionSpawnDirectTargetTransport: { machineId: 'machine-2',
        prepare: async () => ({ ok: true, directory: '/repo', directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null }),
        spawnedSession: { spawn, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' as const }) } } });
    const start = { executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-2' },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      connectedServices: { v: 2 as const, bindingsByServiceId: {} }, profileId: 'work' };
    const result = await deps.sessionSpawnNew({ ...start,
      creationKey: SessionCreationKeyV1Schema.parse('approved-profile-version'),
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'approved-profile-version' }),
      admittedInput: { ...start, profileRevision: { record: 4 } }, actionCaller: { kind: 'host' } });
    expect(spawn.mock.calls.map(([request]) => request)).toMatchObject([{ profileId: 'work', profileRevision: { record: 4 } }]);
    expect(result).toEqual({ type: 'error', code: 'spawn_failed', retryable: false, launchError });
  });

  it('refuses a prepared direct start when the selected Profile revision changed before native launch', async () => {
    const credentials = { token: 'token', encryption: null, credentialProvenance: 'stored_session' } as const;
    const accountSettings = AccountSettingsSchema.parse({});
    resetActiveAccountSettingsSnapshotForTests();
    setActiveAccountSettingsSnapshot({ scopeKey: resolveAccountSettingsScopeKey(credentials), source: 'network',
      settings: accountSettings, rawSettings: {}, settingsVersion: 1, settingsSecretsReadKeys: [], loadedAtMs: 1 });
    const realCatalog = await vi.importActual<typeof import('@/agent/catalog/snapshot')>('@/agent/catalog/snapshot');
    readAgentCatalogSnapshot.mockImplementation(realCatalog.readAgentCatalogSnapshot);
    const realCreation = await vi.importActual<typeof import('@/session/services/createSpawnedSession')>('@/session/services/createSpawnedSession');
    createSpawnedSession.mockImplementation(realCreation.createSpawnedSession);
    lookupSessionsByTags.mockResolvedValue({ state: 'available', tags: [], sessions: [] });
    validateStoredAuthTokenAgainstActiveServer.mockResolvedValue({ state: 'valid', httpStatus: 200 });
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const profileId = 'revision-witness';
    const record = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, promptStack: [], secretBindings: {},
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId,
        name: 'Revision witness', createdAt: 1, updatedAt: 1 } } });
    let revision = 1;
    const catalog = () => ({ status: 'ready' as const, source: 'destination' as const, authority: 'active' as const,
      controlRevision: 1, control: { revision: 1, record: { v: 1 as const, phase: 'active' as const,
        sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [] } },
      records: [{ record, revision }], diagnostics: [], referenceGuardRevision: 1 });
    const spawn = vi.fn<DirectSpawnedSessionTransport['spawn']>(async request => {
      // Supply the receiving Machine boundary and its current catalog. The daemon's
      // launch value projection makes the revision decision from the real wire request.
      const nativeRequest = SpawnDaemonSessionRequestSchema.parse(request);
      const current = readProfilesFromAccountSettings({}, undefined, { lastUsedProfile: null }, catalog());
      const launch = projectAdmittedSpawnProfileValues(nativeRequest, undefined, current);
      return launch.ok ? { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'The Machine accepted an edited Profile' } : launch.result;
    });
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings }),
      sessionSpawnDirectTargetTransport: { machineId: 'machine-2',
        prepare: async () => ({ ok: true, directory: '/repo', directoryKind: 'path', directoryCreationRequired: false, checkout: null }),
        spawnedSession: { spawn, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) } } });
    const executor = createActionExecutor({
      ...deps,
      actionAutomations: createEmptyActionAutomationPort('account'),
      readSessionStartAgentRouting: key => key === buildBackendTargetKeyV2(target) ? { target, key } : undefined,
      profileActionExecute: createProfileActionExecuteV1({ operations: createProfileOperations({
        readCatalog: catalog,
        writeRecord: async () => { throw new Error('Start must not edit the Profile'); },
        deleteRecord: async () => { throw new Error('Start must not delete the Profile'); },
      }) }),
    });
    const prepared = await executor.prepare('session.spawn_new', { creationKey: 'prepared-profile-revision',
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-2' },
      directory: { kind: 'path', path: '/repo' }, organizationPlacement: { sectionId: null, tagIds: [] },
      agentTarget: target, profileId,
      connectedServices: { v: 2, bindingsByServiceId: {} } },
    { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: configuration.activeServerId });
    if (prepared.kind !== 'ready') throw new Error(JSON.stringify(prepared.result));
    revision = 2;
    const result = await prepared.invocation.run();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls.map(([request]) => request)).toMatchObject([{ profileId, profileRevision: { record: 1 } }]);
    expect(result).toMatchObject({ ok: false, errorCode: 'spawn_failed', details: { type: 'error', retryable: false, launchError: {
      code: 'profile_launch_unavailable', profileRefusal: { profileId, reason: 'profile_changed' },
    } } });
  });

  it.each(['agent_cli_missing', 'agent_signed_out', 'SPAWN_VALIDATION_FAILED', 'SPAWN_FAILED', 'INVALID_REQUEST'] as const)(
    'preserves %s from the daemon through real creation settlement', async (errorCode) => {
      const realCatalog = await vi.importActual<typeof import('@/agent/catalog/snapshot')>('@/agent/catalog/snapshot');
      readAgentCatalogSnapshot.mockImplementation(realCatalog.readAgentCatalogSnapshot);
      const realCreation = await vi.importActual<typeof import('@/session/services/createSpawnedSession')>('@/session/services/createSpawnedSession');
      createSpawnedSession.mockImplementation(realCreation.createSpawnedSession);
      lookupSessionsByTags.mockResolvedValue({ state: 'available', tags: [], sessions: [] });
      validateStoredAuthTokenAgainstActiveServer.mockResolvedValue({ state: 'valid', httpStatus: 200 });
      const { AccountEncryptionCurrentnessUnavailableError } = await import('@/api/client/accountEncryptionCurrentness');
      const { readSessionCreationTerminalSpawnErrorDetail } = await import('@/api/session/sessionCreationTerminalSpawnErrorDetail');
      const { buildSessionCreationTerminalSpawnErrorResult } = await import('@/daemon/sessions/onHappySessionWebhook');
      const currentnessDetail = readSessionCreationTerminalSpawnErrorDetail(new AccountEncryptionCurrentnessUnavailableError());
      if (!currentnessDetail) throw new Error('Expected typed currentness failure');
      const resolveSpawnSessionByNonce = vi.fn(async () => ({ status: 'not_found' as const }));
      const spawn = vi.fn(async () => errorCode === 'SPAWN_FAILED'
        ? buildSessionCreationTerminalSpawnErrorResult(currentnessDetail)
        : errorCode === 'INVALID_REQUEST' ? ({ type: 'error' as const, errorCode,
            errorMessage: "Launch profile 'foreign-default-profile' is not present in canonical account settings",
            errorDetail: { kind: 'launch_error' as const, code: 'profile_launch_unavailable',
              message: "Launch profile 'foreign-default-profile' is not present in canonical account settings",
              profileRefusal: { profileId: 'foreign-default-profile', reason: 'profile_overlay_mismatch' as const } } })
        : ({ type: 'error' as const, errorCode, errorMessage: 'Agent setup is required.', ...(errorCode === 'SPAWN_VALIDATION_FAILED' ? {} : { agentId: 'codex' }) }));
      const deps = createCliActionDeps({
        token: 'token', credentials: { token: 'token', encryption: null },
        sessionId: 'sess-parent', mode: 'plain', ctx: null,
        sessionSpawnDirectTargetTransport: {
          machineId: 'machine-1',
          prepare: async () => ({ ok: true, directory: '/repo', directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null }),
          spawnedSession: { spawn, resolveSpawnSessionByNonce },
        },
      });
      const result = await deps.sessionSpawnNew({
        creationKey: SessionCreationKeyV1Schema.parse('agent-preconditions'),
        sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'agent-preconditions' }),
        executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-1' },
        directory: { kind: 'path' as const, path: '/repo' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        connectedServices: { v: 2, bindingsByServiceId: {} }, actionCaller: { kind: 'host' },
      });
      expect(result).toEqual(errorCode === 'SPAWN_FAILED'
        ? { type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code: 'currentness_unavailable',
              message: expect.any(String), currentnessFailure: { reason: 'invalid_response', retryable: false } } }
        : errorCode === 'INVALID_REQUEST'
        ? { type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code: 'profile_launch_unavailable',
              message: "Launch profile 'foreign-default-profile' is not present in canonical account settings",
              profileRefusal: { profileId: 'foreign-default-profile', reason: 'profile_overlay_mismatch' } } }
        : errorCode === 'SPAWN_VALIDATION_FAILED'
        ? { type: 'error', code: 'spawn_failed', retryable: true,
            launchError: { kind: 'launch_error', code: errorCode, message: 'Agent setup is required.' } }
        : { type: 'error', code: errorCode, agentId: 'codex', retryable: false,
            ...(errorCode === 'agent_signed_out' ? { launchError: { kind: 'launch_error', code: errorCode,
              message: expect.any(String), failureCause: { failureReason: 'authentication_required', phase: 'authentication' } } } : {}) });
      expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
      if (errorCode === 'SPAWN_FAILED') {
        expect(spawn).toHaveBeenCalledTimes(1);
        expect(resolveSpawnSessionByNonce).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['provider_not_enabled_on_machine', 'provider_endpoint_unavailable'] as const)(
    'preserves %s from the daemon through real creation settlement', async (code) => {
      const realCatalog = await vi.importActual<typeof import('@/agent/catalog/snapshot')>('@/agent/catalog/snapshot');
      readAgentCatalogSnapshot.mockImplementation(realCatalog.readAgentCatalogSnapshot);
      const realCreation = await vi.importActual<typeof import('@/session/services/createSpawnedSession')>(
        '@/session/services/createSpawnedSession',
      );
      createSpawnedSession.mockImplementation(realCreation.createSpawnedSession);
      lookupSessionsByTags.mockResolvedValue({ state: 'available', tags: [], sessions: [] });
      validateStoredAuthTokenAgainstActiveServer.mockResolvedValue({ state: 'valid', httpStatus: 200 });
      const providerError = createProviderErrorV1(code, { connectionId: 'pc_work', machineId: 'machine-1' });
      const spawn = vi.fn(async () => buildProviderSpawnErrorResult(providerError));
      const deps = createCliActionDeps({
        token: 'token',
        credentials: { token: 'token', encryption: null },
        sessionId: 'sess-parent', mode: 'plain', ctx: null,
        sessionSpawnDirectTargetTransport: {
          machineId: 'machine-1',
          prepare: async () => ({ ok: true, directory: '/repo', directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null }),
          spawnedSession: {
            spawn,
            resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
          },
        },
      });
      const result = await deps.sessionSpawnNew({
        creationKey: SessionCreationKeyV1Schema.parse('provider-recovery'),
        sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'provider-recovery' }),
        executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-1' },
        directory: { kind: 'path' as const, path: '/repo' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        modelSelection: {
          v: 1, updatedAt: 1,
          ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_work'), modelId: 'model-a' },
        },
        connectedServices: { v: 2, bindingsByServiceId: {} },
        actionCaller: { kind: 'host' },
      });
      await expect(createSpawnedSession.mock.results[0]?.value).rejects.toMatchObject({
        details: buildProviderSpawnErrorResult(providerError),
      });
      expect(spawn).toHaveBeenCalled();
      expect(result, JSON.stringify(result)).toEqual({ type: 'error', code: 'spawn_failed', retryable: providerError.retryable, providerError,
        launchError: { kind: 'launch_error', code, message: code },
      });
      expect(SessionSpawnNewResultV1Schema.safeParse(result)).toMatchObject({ success: true, data: result });
    },
  );

  it.each([
    { permissionModes: ['read-only' as const, 'default' as const], launched: 'default' },
    { permissionModes: null, launched: undefined },
  ])('names the permission a caller limit is checked against when the start names none ($launched)', async ({ permissionModes, launched }) => {
    const realCatalog = await vi.importActual<typeof import('@/agent/catalog/snapshot')>('@/agent/catalog/snapshot');
    readAgentCatalogSnapshot.mockImplementation(realCatalog.readAgentCatalogSnapshot);
    const realCreation = await vi.importActual<typeof import('@/session/services/createSpawnedSession')>('@/session/services/createSpawnedSession');
    createSpawnedSession.mockImplementation(realCreation.createSpawnedSession);
    lookupSessionsByTags.mockResolvedValue({ state: 'available', tags: [], sessions: [] });
    validateStoredAuthTokenAgainstActiveServer.mockResolvedValue({ state: 'valid', httpStatus: 200 });
    const spawn = vi.fn<DirectSpawnedSessionTransport['spawn']>(async () => buildProviderSpawnErrorResult(createProviderErrorV1('permission_mode_not_granted')));
    const deps = createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null }, sessionId: 'sess-parent', mode: 'plain', ctx: null,
      sessionSpawnDirectTargetTransport: {
        machineId: 'machine-1',
        prepare: async () => ({ ok: true, directory: '/repo', directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null }),
        spawnedSession: { spawn, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
      },
    });
    const creationKey = SessionCreationKeyV1Schema.parse('limited-caller');
    const result = await deps.sessionSpawnNew({
      creationKey, sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-1' },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      connectedServices: { v: 2, bindingsByServiceId: {} },
      callerInputConstraints: { models: null, permissionModes },
      actionCaller: { kind: 'host' },
    });
    const request = spawn.mock.calls[0]?.[0];
    expect(request?.permissionMode).toBe(launched);
    // A Session whose first launch failed starts again from this record.
    expect(request?.sessionCreationCorrespondence?.recipe.requestedPermissionMode).toBe(launched ?? null);
    expect(result).toMatchObject({ type: 'error', launchError: { code: 'permission_mode_not_granted',
      message: launched ? expect.stringContaining('read-only, default') : 'permission_mode_not_granted' } });
  });

  it('reaches the daemon transport with the canonical Agent key the model selection was authored with', async () => {
    const agentTargetKey = 'agent:happier.agent.claude/claude';
    const realCatalog = await vi.importActual<typeof import('@/agent/catalog/snapshot')>('@/agent/catalog/snapshot');
    readAgentCatalogSnapshot.mockImplementation(realCatalog.readAgentCatalogSnapshot);
    const realCreation = await vi.importActual<typeof import('@/session/services/createSpawnedSession')>(
      '@/session/services/createSpawnedSession',
    );
    createSpawnedSession.mockImplementation(realCreation.createSpawnedSession);
    lookupSessionsByTags.mockResolvedValue({ state: 'available', tags: [], sessions: [] });
    validateStoredAuthTokenAgainstActiveServer.mockResolvedValue({ state: 'valid', httpStatus: 200 });
    const providerError = createProviderErrorV1('provider_endpoint_unavailable', { connectionId: 'pc_work', machineId: 'machine-1' });
    const spawn = vi.fn(async () => buildProviderSpawnErrorResult(providerError));
    const deps = createCliActionDeps({
      token: 'token',
      credentials: { token: 'token', encryption: null },
      sessionId: 'sess-parent', mode: 'plain', ctx: null,
      sessionSpawnDirectTargetTransport: {
        machineId: 'machine-1',
        prepare: async () => ({ ok: true, directory: '/repo', directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null }),
        spawnedSession: {
          spawn,
          resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
        },
      },
    });

    await deps.sessionSpawnNew({
      creationKey: SessionCreationKeyV1Schema.parse('model-selection-key'),
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'model-selection-key' }),
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-1' },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      modelSelection: {
        v: 1, updatedAt: 1,
        ref: { agentTargetKey, providerConnectionId: null, modelId: 'claude-sonnet-5' },
      },
      configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: 'claude-sonnet-5', updatedAtMs: 1 },
        permissionIntent: { value: 'default', updatedAtMs: 1 }, options: {}, workspaceWrites: 'deny' },
      connectedServices: { v: 2, bindingsByServiceId: {} },
      actionCaller: { kind: 'host' },
    });

    // The daemon routes by the backend target but keys the selection by the one
    // canonical Agent key, so nothing is translated at this seam.
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
      backendTarget: expect.objectContaining({ backendId: 'claude' }),
      workspaceWrites: 'deny',
      modelSelection: expect.objectContaining({
        ref: expect.objectContaining({ agentTargetKey, modelId: 'claude-sonnet-5' }),
      }),
    }), {});
  });

  it('routes a filtered Session list through the canonical list service with both scope and cancellation', async () => {
    const query = {
      v: 1 as const,
      storage: 'active' as const,
      includeInactive: false,
      scope: 'assigned_to_me' as const,
      attention: 'any' as const,
      audiences: { include: [], exclude: [] },
      tagIds: { include: [], exclude: [] },
    };
    const signal = new AbortController().signal;
    const credentials = {
      token: 'token-1',
      encryption: null,
    } as const;
    listSessions.mockResolvedValueOnce({
      sessions: [],
      nextCursor: 'cursor_v1_next',
      hasNext: true,
      attentionNextCursor: 'cursor_v1_attention',
      attentionHasNext: true,
    });
    const deps = createCliActionDeps({
      token: credentials.token,
      credentials,
      serverId: 'home-1',
      serverHttpBaseUrl: 'https://home-1.example.test',
      sessionId: 'session-1',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionList({
      context: actionContext,
      query,
      view: 'summary',
      serverId: 'home-1',
      signal,
    })).resolves.toMatchObject({
      nextCursor: 'cursor_v1_next',
      attentionNextCursor: 'cursor_v1_attention',
    });
    expect(listSessions).toHaveBeenCalledWith({
      credentials,
      contributionAccountCredentials: credentials,
      contributionRegistry: undefined,
      happyHomeDir: undefined,
      includeResumeStatus: undefined,
      serverFeaturesSnapshot: undefined,
      query,
      view: 'summary',
      includeSystem: false,
      resumableOnly: false,
      includeRows: false,
      includeLastMessagePreview: false,
      resolveAuthorizationHeaders: expect.any(Function),
      signal,
    });
  });

  it('keeps a fixed Session-list Home id and HTTP endpoint together at the dependency boundary', async () => {
    const credentials = { token: 'token-1', encryption: null } as const;
    let observedServerHttpBaseUrl: string | null = null;
    listSessions.mockImplementationOnce(async () => {
      observedServerHttpBaseUrl = resolveServerHttpBaseUrl();
      return { sessions: [], nextCursor: null, hasNext: false };
    });
    const deps = createCliActionDeps({
      token: credentials.token,
      credentials,
      serverId: 'home-fixed',
      serverHttpBaseUrl: 'https://fixed-home.example.test/',
      sessionId: 'session-1',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionList({ context: actionContext, serverId: 'home-fixed' })).resolves.toMatchObject({
      sessions: [],
      nextCursor: null,
      hasNext: false,
    });
    expect(observedServerHttpBaseUrl).toBe('https://fixed-home.example.test');
  });

  it('binds the authenticated plugin-permission operation owner into ActionExecutor deps', async () => {
    const executePermissionAction = vi.fn(async () => ({ grants: [], pendingRequests: [] }));
    createPluginPermissionGrantActionExecutor.mockReturnValue(executePermissionAction);
    const credentials = {
      token: 'token',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
    };
    const deps = createCliActionDeps({
      token: credentials.token,
      credentials,
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
    });
    const request = {
      actionId: 'plugins.permissions.grants.list' as const,
      input: {
        pluginId: 'acme.voice',
        includeRevoked: false,
        includeResolvedRequests: false,
        limit: 50,
      },
      caller: { kind: 'plugin' as const, pluginId: 'acme.voice' },
    };

    await expect(deps.pluginPermissionGrantAction?.(request))
      .resolves.toEqual({ grants: [], pendingRequests: [] });
    expect(createPluginPermissionGrantActionExecutor).toHaveBeenCalledWith({ credentials });
    expect(executePermissionAction).toHaveBeenCalledWith(request);
  });

  it('binds the credentialed review-comment transport without defaulting a plugin principal to the user', async () => {
    const executeReviewCommentAction = vi.fn(async () => ({ items: [], cursor: null }));
    createCliReviewCommentActionExecutorFromCredentials.mockReturnValue(executeReviewCommentAction);
    const credentials = {
      token: 'token',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
    };
    const deps = createCliActionDeps({
      token: credentials.token,
      credentials,
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
    });
    const reviewCommentPrincipal = {
      actor: { kind: 'plugin' as const, pluginId: 'acme.review' },
    };
    const signal = new AbortController().signal;

    await expect(deps.reviewCommentAction?.({
      actionId: 'reviews.comments.list',
      input: { projectId: 'project-1' },
      reviewCommentPrincipal,
      signal,
    })).resolves.toEqual({ items: [], cursor: null });

    expect(createCliReviewCommentActionExecutorFromCredentials).toHaveBeenCalledWith({ credentials });
    expect(executeReviewCommentAction).toHaveBeenCalledWith(
      'reviews.comments.list',
      { projectId: 'project-1' },
      { principal: reviewCommentPrincipal, signal },
    );
  });

  it('preserves the active transition owner result when setting a session model', async () => {
    setSessionModel.mockResolvedValue({
      ok: true,
      status: 'applied',
      sessionId: 'sess-1',
      modelId: 'model-a',
      activeSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: ProviderConnectionIdSchema.parse('pc_work'),
        modelId: 'model-a',
      },
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionModelSet?.({
      sessionId: 'sess-1',
      modelId: 'model-a',
      providerConnectionId: ProviderConnectionIdSchema.parse('pc_work'),
    })).resolves.toEqual({
      ok: true,
      status: 'applied',
      sessionId: 'sess-1',
      modelId: 'model-a',
      activeSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: 'pc_work',
        modelId: 'model-a',
      },
    });

    expect(setSessionModel).toHaveBeenCalledWith(expect.objectContaining({
      idOrPrefix: 'sess-1',
      modelId: 'model-a',
      providerConnectionId: 'pc_work',
    }));
  });

  it('preserves the inactive intent owner timestamp and structured selection', async () => {
    const selection = {
      agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: ProviderConnectionIdSchema.parse('pc_work'),
      modelId: 'model-a',
    };
    setSessionModel.mockResolvedValue({
      ok: true,
      status: 'intent_updated',
      sessionId: 'sess-1',
      modelId: 'model-a',
      selection,
      updatedAt: 123,
      metadata: { ignored: true },
      version: 7,
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionModelSet?.({
      sessionId: 'sess-1',
      modelId: 'model-a',
      providerConnectionId: selection.providerConnectionId,
    })).resolves.toEqual({
      ok: true,
      status: 'intent_updated',
      sessionId: 'sess-1',
      modelId: 'model-a',
      selection,
      updatedAt: 123,
    });
  });

  it('preserves exact active and requested facts when a session model transition requires restart', async () => {
    setSessionModel.mockResolvedValue({
      ok: false,
      status: 'restart_required',
      sessionId: 'sess-1',
      activeSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: ProviderConnectionIdSchema.parse('pc_work'),
        modelId: 'model-old',
      },
      requestedSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: ProviderConnectionIdSchema.parse('pc_other'),
        modelId: 'model-a',
      },
      reason: 'provider_source_change_requires_restart',
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionModelSet?.({
      sessionId: 'sess-1',
      modelId: 'model-a',
      providerConnectionId: 'pc_other',
    })).resolves.toEqual({
      ok: false,
      errorCode: 'restart_required',
      error: expect.any(String),
      details: {
        ok: false,
        status: 'restart_required',
        sessionId: 'sess-1',
        activeSelection: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: 'pc_work',
          modelId: 'model-old',
        },
        requestedSelection: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: 'pc_other',
          modelId: 'model-a',
        },
        reason: 'provider_source_change_requires_restart',
      },
    });
  });

  it.each(['own', 'delegated'] as const)('settles canonical session.spawn_new with exact placement and an atomic %s attachment handoff', async (kind) => {
    const declaringPluginId = kind === 'delegated' ? 'happier.triage' : 'acme.plugin';
    const { createTargetComposerAttachmentRegistry } = await import('@/plugins/runtime/lifecycle/contributions/targetComposerAttachments');
    const attachmentRegistry = createTargetComposerAttachmentRegistry({
      declaredAttachments: [{ attachment: { pluginId: declaringPluginId, localId: 'entry' },
        title: { key: 'entry.title', fallback: 'Entry' }, cardinality: 'many',
        valueSchema: { type: 'object', properties: { v: { const: 1 }, entryId: { type: 'string' } },
          required: ['v', 'entryId'], additionalProperties: false } }],
      targetRegistrations: [], activateAttachmentOnDemand: async () => {},
      resolveOccurrenceLifecycle: () => ({ isCurrent: () => true, retirementSignal: new AbortController().signal }),
      createInvocationContext: () => { throw new Error('Draft qualification cannot invoke a plugin callback'); },
    });
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'plugin:acme.plugin',
      creationKey: 'create-1',
    });
    const creationKey = SessionCreationKeyV1Schema.parse('create-1');
    let capturedInitialInputHandoff: unknown;
    const machineAdmissionTransport = vi.fn(async () => ({
      status: 'accepted' as const,
      localId: 'plugin-input-v1:spawn-transport',
    }));
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/exact',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    createSpawnedSession.mockImplementation(async (input) => {
      const initialInputHandoff = input.buildInitialInputHandoff?.('plugin-input-v1:spawn-transport');
      capturedInitialInputHandoff = initialInputHandoff;
      expect(initialInputHandoff).toMatchObject({
        localId: 'plugin-input-v1:spawn-transport',
        inputAdmission: {
          provenance: {
            v: 1,
            kind: 'pluginSession',
            pluginId: 'acme.plugin',
            contributionLocalId: 'spawn',
            surface: 'unspecified',
          },
          request: {
            v: 1,
            producer: 'pluginSession',
            caller: {
              kind: 'plugin',
              pluginId: 'acme.plugin',
              contributionLocalId: 'spawn',
            },
            permission: {},
          },
        },
        meta: {
          happierStructuredInputV1: {
            v: 1,
            mentions: [{ kind: 'partner.reference', ref: 'partner:issue-42', token: '@issue' }],
            composerAttachments: [{
              v: 1,
              instanceId: 'plugin-input-v1:spawn-transport#0',
              attachment: { localId: 'entry' },
              key: 'forge/items:pull-request:origin:42',
              value: { v: 1, entryId: '42' },
              presentation: {
                label: 'Replace the duplicated normalizer',
                description: 'example/repository',
                typeLabel: 'Replace the duplicated normalizer',
              },
            }],
          },
        },
      });
      return {
        disposition: 'rejoined',
        sessionId: 'sess-new',
        organizationPlacement: { folderId: 'folder-1', tagIds: ['tag-a', 'tag-b'] },
        initialInput: {
          status: 'alreadyAccepted',
          localId: initialInputHandoff!.localId,
        },
        session: { id: 'sess-new' },
      };
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
      happyHomeDir: '/tmp/happier-home',
      machineAdmissionTransport,
      resolveComposerAttachmentSendPreparation: () => attachmentRegistry,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey,
      sessionCreationTag,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      organizationPlacement: {
        folderId: 'folder-1',
        tagIds: ['tag-b', 'tag-a'],
      },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      modelSelection: {
        v: 1,
        updatedAt: 4,
        ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex',
          providerConnectionId: null,
          modelId: 'gpt-5',
        },
      },
      title: 'Atomic title',
      initialInput: {
        text: 'Inspect the repository',
        structuredInput: { v: 1, mentions: [{ kind: 'partner.reference', ref: 'partner:issue-42', token: '@issue' }] },
        attachments: [{
          attachmentLocalId: 'entry',
          value: {
            key: 'forge/items:pull-request:origin:42',
            value: { v: 1, entryId: '42' },
            presentation: {
              label: 'Replace the duplicated normalizer',
              description: 'example/repository',
            },
          },
        }],
      },
      environmentVariables: { TOKEN: 'raw-launch-value' },
      actionRequestId: 'spawn-attempt-1',
      actionCaller: {
        kind: 'plugin',
        pluginId: 'acme.plugin',
        contributionLocalId: 'spawn',
        ...(kind === 'delegated' ? { initiatingCaller: { kind: 'plugin' as const, pluginId: declaringPluginId } } : {}),
      },
      callerSurface: 'plugin',
    })).resolves.toEqual({
      type: 'success',
      disposition: 'rejoined',
      sessionId: 'sess-new',
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      organizationPlacement: {
        folderId: 'folder-1',
        tagIds: ['tag-a', 'tag-b'],
      },
      initialInput: {
        status: 'alreadyAccepted',
        localId: expect.stringMatching(/^plugin-input-v1:/u),
      },
    });

    expect(capturedInitialInputHandoff).toMatchObject({ meta: { happierStructuredInputV1: {
      composerAttachments: [{ attachment: { pluginId: declaringPluginId, localId: 'entry' } }],
    } } });
    expect(createSpawnedSession).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/repo/exact',
      machineId: 'machine-exact',
      sessionCreationTag,
      organizationPlacement: {
        folderId: 'folder-1',
        tagIds: ['tag-a', 'tag-b'],
      },
      initialTitle: 'Atomic title',
      initialInput: {
        text: 'Inspect the repository',
        structuredInput: { v: 1, mentions: [{ kind: 'partner.reference', ref: 'partner:issue-42', token: '@issue' }] },
        attachments: [{
          attachmentLocalId: 'entry',
          value: {
            key: 'forge/items:pull-request:origin:42',
            value: { v: 1, entryId: '42' },
            presentation: {
              label: 'Replace the duplicated normalizer',
              description: 'example/repository',
            },
          },
        }],
      },
      buildInitialInputHandoff: expect.any(Function),
      machineAdmissionTransport,
      spawnNonce: expect.stringMatching(/^session\.spawn_new\.action:/u),
      sessionCreationCorrespondence: expect.objectContaining({
        v: 1,
        sessionCreationTag,
        recipe: expect.objectContaining({
          execution: {
            machineId: 'machine-exact',
            directory: { kind: 'path' as const, path: '/repo/exact' },
          },
          organization: {
            folderId: 'folder-1',
            tagIds: ['tag-a', 'tag-b'],
          },
          agentTarget: {
            kind: 'agent',
            identity: {
              pluginId: 'happier.agent.codex',
              localId: 'codex',
            },
          },
        }),
      }),
    }));
    // Raw launch environment reaches the direct spawn verbatim and never the
    // server-visible creation correspondence.
    expect(createSpawnedSession.mock.calls[0]?.[0]).toMatchObject({
      environmentVariables: { TOKEN: 'raw-launch-value' },
    });
    expect(createSpawnedSession.mock.calls[0]?.[0]?.sessionCreationCorrespondence?.recipe)
      .not.toHaveProperty('environmentVariables');
    expect(createSpawnedSession.mock.calls[0]?.[0]).not.toHaveProperty('pendingFirstInput');
    expect(createSpawnedSession.mock.calls[0]?.[0]).not.toHaveProperty('tag');
    expect(createSpawnedSession.mock.calls[0]?.[0]).not.toHaveProperty('path');
    expect(callExactMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-exact',
      method: RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      request: { directory: { kind: 'path', path: '/repo/exact' }, sessionCreationTag, prepareAgentIsolationMember: true },
    }));
  });

  it('uses the host-private exact target transport for a portable Account server identity', async () => {
    const controller = new AbortController();
    const prepare = vi.fn(async () => ({
      ok: true as const,
      directory: '/repo/direct',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    }));
    const spawnedSession = {
      spawn: vi.fn(async () => ({ type: 'success' as const, sessionId: 'sess-direct' })),
      resolveSpawnSessionByNonce: vi.fn(),
    };
    createSpawnedSession.mockResolvedValue({
      disposition: 'created',
      sessionId: 'sess-direct',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      serverIdentityId: 'srv_account_current',
      sessionId: 'cli-global',
      mode: 'plain',
      ctx: null,
      sessionSpawnDirectTargetTransport: {
        machineId: 'machine-exact',
        prepare,
        spawnedSession,
      },
    });

    await expect(deps.sessionSpawnNew({
      creationKey: SessionCreationKeyV1Schema.parse('automation-run:run-1'),
      sessionCreationTag: deriveSessionCreationTagV1({
        callerCreationNamespace: 'automation:automation-1',
        creationKey: 'automation-run:run-1',
      }),
      executionTarget: {
        serverId: 'srv_account_current',
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/direct' },
      organizationPlacement: { folderId: null, tagIds: [] },
      placementOrigin: {
        kind: 'machine_pool',
        poolId: '0191f11b-4ab2-7ef2-8dd2-268abc9c191f',
      },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      connectedServices: { v: 2, bindingsByServiceId: {} },
      actionCaller: {
        kind: 'automationRun',
        automationId: 'automation-1',
        runId: 'run-1',
        cause: { kind: 'manual', invokedAt: 1 },
      },
      callerSurface: 'cli',
      signal: controller.signal,
    })).resolves.toMatchObject({
      type: 'success',
      sessionId: 'sess-direct',
    });

    expect(prepare).not.toHaveBeenCalled();
    expect(callExactMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-exact', method: RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      signal: controller.signal,
      request: { directory: { kind: 'path', path: '/repo/direct' }, prepareAgentIsolationMember: true,
        sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'automation:automation-1', creationKey: 'automation-run:run-1' }) },
    }));
    expect(createSpawnedSession).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-exact',
      placementOrigin: {
        kind: 'machine_pool',
        poolId: '0191f11b-4ab2-7ef2-8dd2-268abc9c191f',
      },
    }));
    const creation: Parameters<typeof import('@/session/services/createSpawnedSession').createSpawnedSession>[0]
      = createSpawnedSession.mock.lastCall?.[0];
    if (!creation.directTransport) throw new Error('Expected exact target transport');
    const request = SpawnDaemonSessionRequestSchema.parse({
      directory: '/repo/direct', machineId: 'machine-exact',
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    });
    await expect(creation.directTransport.spawn(request, { signal: controller.signal }))
      .resolves.toEqual({ type: 'success', sessionId: 'sess-direct' });
    expect(spawnedSession.spawn).toHaveBeenCalledWith(request, { signal: controller.signal });
  });

  it('passes pool origin to a remote spawn only when the target advertises support', async () => {
    const placementOrigin = {
      kind: 'machine_pool' as const,
      poolId: '0191f11b-4ab2-7ef2-8dd2-268abc9c191f',
    };
    createSpawnedSession.mockResolvedValue({
      disposition: 'created',
      sessionId: 'sess-origin',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
    });
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/exact',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    machineOperationProtocolCapabilities = {
      capabilities: {
        sessionSpawn: { protocolVersions: [1] },
        sessionSpawnPlacementOrigin: { protocolVersions: [1] },
      },
      revision: 2,
    };
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('pool-origin-supported'),
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'pool-origin-supported' }),
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-exact' },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      placementOrigin,
      agentTarget: {
        kind: 'agent',
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      },
      actionCaller: { kind: 'host' },
    });

    expect(createSpawnedSession).toHaveBeenCalledWith(expect.objectContaining({ placementOrigin }));
  });

  it.each([
    { requester: 'guest', manager: { sessionId: 'sess-parent', setByAnotherPerson: true } },
    { requester: 'owner', manager: { sessionId: 'sess-parent' } },
  ])('tells Home whether the helper Session was started for another person ($requester)', async ({ requester, manager }) => {
    createSpawnedSession.mockResolvedValue({ disposition: 'created', sessionId: 'sess-helper',
      organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } });
    mockPreparedMachineRpc({ ok: true, directory: '/repo/exact', directoryKind: 'path' as const,
      directoryCreationRequired: false, checkout: null });
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      sessionId: 'sess-parent', mode: 'plain', ctx: null });
    const creationKey = SessionCreationKeyV1Schema.parse(`helper-${requester}`);
    await deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} }, creationKey,
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-exact' },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      manager: { sessionId: 'sess-parent' },
      actionCaller: { kind: 'session', sessionId: 'sess-parent', starterDepth: 0, turnDepth: 0 },
      context: { runtimeAccountId: 'owner', actionCaller: { kind: 'session', sessionId: 'sess-parent', starterDepth: 0, turnDepth: 0 },
        actionRequestAttributionV1: { requestRef: 'turn', requester: { serverId: 'home', accountId: requester },
          persona: { serverId: 'home', sessionId: 'sess-parent' }, origin: null } },
    });
    expect(createSpawnedSession.mock.lastCall?.[0].manager).toEqual(manager);
  });

  it('forwards an admitted managed-target placement to the daemon spawn and keeps it in the Session record', async () => {
    const managedTargetPlacement = { managedId: 'managed-1', workspaceRoot: '/workspace' };
    createSpawnedSession.mockResolvedValue({
      disposition: 'created',
      sessionId: 'sess-origin',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
    });
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/exact',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    machineOperationProtocolCapabilities = {
      capabilities: {
        sessionSpawn: { protocolVersions: [1] },
        sessionSpawnPlacementOrigin: { protocolVersions: [1] },
      },
      revision: 2,
    };
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('managed-target-placement'),
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'managed-target-placement' }),
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-exact' },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      managedTargetPlacement,
      agentTarget: {
        kind: 'agent',
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      },
      actionCaller: { kind: 'host' },
    });

    expect(createSpawnedSession).toHaveBeenCalledWith(expect.objectContaining({ managedTargetPlacement,
      sessionCreationCorrespondence: expect.objectContaining({ recipe: expect.objectContaining({ managedTargetPlacement }) }) }));
  });

  it('omits cosmetic pool origin before dispatch when the remote target lacks support', async () => {
    const placementOrigin = {
      kind: 'machine_pool' as const,
      poolId: '0191f11b-4ab2-7ef2-8dd2-268abc9c191f',
    };
    createSpawnedSession.mockResolvedValue({
      disposition: 'created',
      sessionId: 'sess-origin-omitted',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
    });
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/exact',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    machineOperationProtocolCapabilities = {
      capabilities: { sessionSpawn: { protocolVersions: [1] } },
      revision: 1,
    };
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('pool-origin-unsupported'),
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'pool-origin-unsupported' }),
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-exact' },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      placementOrigin,
      agentTarget: {
        kind: 'agent',
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      },
      actionCaller: { kind: 'host' },
    });

    expect(createSpawnedSession).toHaveBeenCalledWith(
      expect.not.objectContaining({ placementOrigin: expect.anything() }),
    );
  });

  it('compares Agent child-Session choices with the live parent before approval', async () => {
    const credentials = { token: 'token', encryption: null };
    const accountSettings = AccountSettingsSchema.parse({});
    const machineDriveReach = { kind: 'own_machine' } as const;
    setActiveAccountSettingsSnapshot({ scopeKey: resolveAccountSettingsScopeKey(credentials), source: 'network',
      settings: accountSettings, rawSettings: {}, settingsVersion: 1, settingsSecretsReadKeys: [], loadedAtMs: 1,
      promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
    const deps = createCliActionDeps({
      token: 'token',
      credentials,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings }),
      readAgentStartPolicy: async () => ({ ...projectRequesterAgentStartPolicyV1(accountSettings), machineDriveReach }),
      readRoleSources: createRoleSourceReaderV1({}),
      sessionId: 'parent-session',
      rawSession: { path: '/repo/current', machineId: 'machine-current', workDepth: 0 },
      getCurrentSessionBackendTarget: () => ({
        kind: 'backend',
        backendId: 'codex',
        sourceKind: 'built_in',
      }),
      getCurrentAppliedChildSelection: () => ({ status: 'applied',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        modelId: null, connectedServices: null }),
      mode: 'plain',
      ctx: null,
    });
    const policy = SessionAgentSpawnPolicyV1StrictSchema.parse({
      v: 1 as const,
      allowCustomDirectory: false,
      allowBackendTargetOverride: false,
      allowModelOverride: false,
      allowPermissionModeOverride: false,
      allowAgentModeOverride: false,
      allowConfigOptionOverrides: false,
      allowProfileOverride: false,
      allowConnectedServicesOverride: false,
      allowMcpSelectionOverride: false,
      allowTranscriptStorageOverride: false,
      permissionCeiling: null,
    });
    const baseInput = {
      creationKey: SessionCreationKeyV1Schema.parse('agent-child'),
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-current' },
      directory: { kind: 'path' as const, path: '/repo/current' },
      agentTarget: {
        kind: 'agent' as const,
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      },
    };

    const context = await deps.resolveAgentStartContext?.({ defaultSessionId: 'parent-session', callerPermissionMode: 'default' });
    expect(context).not.toBeNull();
    if (!context || 'ok' in context) throw new Error('parent snapshot unavailable');
    const facts = { machineId: baseInput.executionTarget.machineId, directory: baseInput.directory.path, agentTarget: baseInput.agentTarget };
    expect(admitAgentStartV1(policy, { kind: 'spawn_new', facts }, context)).toMatchObject({ ok: true });
    expect(admitAgentStartV1(policy, { kind: 'spawn_new', facts: { ...facts, machineId: 'machine-other' } }, context))
      .toMatchObject({
        ok: false,
        refusal: { code: 'machine_reach_denied', machineId: 'machine-other', rule: machineDriveReach },
      });
  });

  it('preserves a portable Account server identity in target-owned directory approval on the exact daemon', async () => {
    const prepare = vi.fn(async () => ({
      ok: true as const,
      directory: '/repo/new-directory',
      directoryKind: 'path' as const, directoryCreationRequired: true,
      checkout: null,
    }));
    mockPreparedMachineRpc(await prepare());
    prepare.mockClear();
    const input = {
      creationKey: SessionCreationKeyV1Schema.parse('portable-directory-approval'),
      executionTarget: {
        serverId: 'srv_account_current',
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/new-directory' },
      agentTarget: {
        kind: 'agent' as const,
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
    };
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'cli-global',
      mode: 'plain',
      ctx: null,
      sessionSpawnDirectTargetTransport: {
        machineId: 'machine-exact',
        prepare,
        spawnedSession: {
          spawn: vi.fn(),
          resolveSpawnSessionByNonce: vi.fn(),
        },
      },
    });

    await expect(deps.sessionSpawnNewDirectoryApprovalPreflight?.({ input })).resolves.toMatchObject({
      type: 'approval_required',
      approval: {
        v: 1,
        executionTarget: input.executionTarget,
        directory: '/repo/new-directory',
      },
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(callExactMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-exact', method: RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
    }));
    expect(callMachineRpc).not.toHaveBeenCalled();
  });

  it('requires exact target directory approval before the private spawn bridge can create a missing directory', async () => {
    const v2Input = {
      creationKey: SessionCreationKeyV1Schema.parse('create-missing-directory'),
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/new-directory' },
      agentTarget: {
        kind: 'agent' as const,
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
    };
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: v2Input.creationKey,
    });
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/new-directory',
      directoryKind: 'path' as const, directoryCreationRequired: true,
      checkout: null,
    });
    createSpawnedSession.mockResolvedValue({
      disposition: 'created',
      sessionId: 'sess-directory-approved',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
      session: { id: 'sess-directory-approved' },
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    const preflight = await deps.sessionSpawnNewDirectoryApprovalPreflight?.({ input: v2Input });
    expect(preflight).toMatchObject({
      type: 'approval_required',
      approval: {
        v: 1,
        executionTarget: v2Input.executionTarget,
        directory: '/repo/new-directory',
      },
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      ...v2Input,
      sessionCreationTag,
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({
      type: 'error',
      code: 'permission_denied',
      retryable: false,
    });
    expect(createSpawnedSession).not.toHaveBeenCalled();

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      ...v2Input,
      sessionCreationTag,
      actionCaller: { kind: 'host' },
      sessionCreationDirectoryApproval: {
        v: 1,
        executionTarget: {
          ...v2Input.executionTarget,
          machineId: 'different-machine',
        },
        directory: '/repo/new-directory',
      },
    })).resolves.toEqual({
      type: 'error',
      code: 'permission_denied',
      retryable: false,
    });
    expect(createSpawnedSession).not.toHaveBeenCalled();

    if (!preflight || preflight.type !== 'approval_required') {
      throw new Error('expected target-owned directory approval preflight');
    }
    const approved = await deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      ...v2Input,
      sessionCreationTag,
      actionCaller: { kind: 'host' },
      sessionCreationDirectoryApproval: preflight.approval,
    });
    expect(approved, JSON.stringify(approved)).toMatchObject({
      type: 'success',
      sessionId: 'sess-directory-approved',
    });
    expect(createSpawnedSession).toHaveBeenCalledWith(expect.objectContaining({
      approvedNewDirectoryCreation: true,
      directory: '/repo/new-directory',
    }));
  });

  it('delegates a sourceContext spawn to the canonical creator as a replay-seeded creation', async () => {
    installMachineActionBootstrapBatchFixture({
      id: 'machine-exact',
      operationProtocolCapabilities: machineOperationProtocolCapabilities.capabilities,
      operationProtocolCapabilitiesRevision: machineOperationProtocolCapabilities.revision,
    });
    const v2Input = {
      creationKey: SessionCreationKeyV1Schema.parse('configure-from-source'),
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: {
        kind: 'agent' as const,
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      },
      sourceContext: {
        v: 1 as const,
        kind: 'session_replay' as const,
        sourceSessionId: 'source-session',
        forkPoint: { type: 'seq' as const, upToSeqInclusive: 12 },
      },
    };
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: v2Input.creationKey,
    });
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    fetchSessionByIdCompat.mockResolvedValue({ share: null, machineId: 'machine-exact' });
    resolveReplaySeedDraft.mockResolvedValue({
      status: 'seeded',
      seedDraft: 'Continue this conversation',
      dialog: [],
      summaryText: null,
      sourceCutoffSeqInclusive: 12,
      referencedSessionMediaWorkspacePaths: [],
    });
    createSpawnedSession.mockResolvedValue({
      disposition: 'created',
      sessionId: 'sess-source-context',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'cli-global',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      ...v2Input,
      sessionCreationTag,
      actionCaller: { kind: 'host' },
    })).resolves.toMatchObject({ type: 'success', sessionId: 'sess-source-context' });

    // The ingress must hand the resolved recipe to the canonical creator rather
    // than reacquiring any creation behaviour of its own.
    const spawnArgs = createSpawnedSession.mock.calls[0]?.[0];
    expect(spawnArgs?.replaySeededCreation).toMatchObject({
      tag: sessionCreationTag,
      sourceRecipe: { sourceSessionId: 'source-session', cutoffSeqInclusive: 12 },
    });
    expect(spawnArgs?.replaySeededCreation?.metadata).toMatchObject({
      forkV1: {
        v: 1,
        parentSessionId: 'source-session',
        parentCutoffSeqInclusive: 12,
        strategy: 'replay',
      },
      replaySeedV1: {
        v: 1,
        seedText: 'Continue this conversation',
        sourceSessionId: 'source-session',
        sourceCutoffSeqInclusive: 12,
      },
    });
    // The recipe travels inside the canonical creation identity, never as a
    // second correspondence recipe field.
    expect(spawnArgs?.sessionCreationTag).toBe(sessionCreationTag);
  });

  it('rejoins a latest sourceContext attempt without resolving latest a second time', async () => {
    installMachineActionBootstrapBatchFixture({
      id: 'machine-exact',
      operationProtocolCapabilities: machineOperationProtocolCapabilities.capabilities,
      operationProtocolCapabilitiesRevision: machineOperationProtocolCapabilities.revision,
    });
    const sourceContext = {
      v: 1 as const,
      kind: 'session_replay' as const,
      sourceSessionId: 'source-session',
      forkPoint: { type: 'latest' as const },
    };
    const creationKey = SessionCreationKeyV1Schema.parse('resume-source-context-latest');
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey,
    });
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    createSpawnedSession.mockResolvedValue({
      disposition: 'rejoined',
      sessionId: 'sess-source-context',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'cli-global',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey,
      sessionCreationTag,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: {
        kind: 'agent',
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      },
      sourceContext,
      actionRequestId: 'resume-source-context-latest-attempt',
      resumeActionRequest: true,
      actionCaller: { kind: 'host' },
    })).resolves.toMatchObject({
      type: 'success',
      disposition: 'rejoined',
      sessionId: 'sess-source-context',
    });

    expect(fetchSessionByIdCompat).not.toHaveBeenCalled();
    expect(resolveReplaySeedDraft).not.toHaveBeenCalled();
    expect(createSpawnedSession).toHaveBeenCalledWith(expect.objectContaining({
      sourceContext,
      resumeOnly: true,
    }));
    expect(createSpawnedSession.mock.calls[0]?.[0]).not.toHaveProperty('replaySeededCreation');
  });

  it('refuses a shared sourceContext before it creates a child Session', async () => {
    installMachineActionBootstrapBatchFixture({
      id: 'machine-exact',
      operationProtocolCapabilities: machineOperationProtocolCapabilities.capabilities,
      operationProtocolCapabilitiesRevision: machineOperationProtocolCapabilities.revision,
    });
    const v2Input = {
      creationKey: SessionCreationKeyV1Schema.parse('shared-source-context'),
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: {
        kind: 'agent' as const,
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      },
      sourceContext: {
        v: 1 as const,
        kind: 'session_replay' as const,
        sourceSessionId: 'shared-source-session',
        forkPoint: { type: 'latest' as const },
      },
    };
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    fetchSessionByIdCompat.mockResolvedValue({
      share: { accessLevel: 'edit', canApprovePermissions: false },
      machineId: 'machine-exact',
    });
    resolveReplaySeedDraft.mockResolvedValue({
      status: 'seeded',
      seedDraft: 'Do not copy this shared Session.',
      dialog: [],
      summaryText: null,
      sourceCutoffSeqInclusive: 12,
      referencedSessionMediaWorkspacePaths: [],
    });
    createSpawnedSession.mockResolvedValue({
      disposition: 'created',
      sessionId: 'must-not-exist',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'cli-global',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      ...v2Input,
      sessionCreationTag: deriveSessionCreationTagV1({
        callerCreationNamespace: 'user',
        creationKey: v2Input.creationKey,
      }),
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({
      type: 'error',
      code: 'permission_denied',
      retryable: false,
    });

    expect(createSpawnedSession).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'an encrypted source this computer holds no key for',
      source: { encryptionMode: 'e2ee', dataEncryptionKey: null, metadata: 'sealed' }, seed: { status: 'unavailable' },
      expected: { type: 'error', code: 'session_data_key_unavailable', retryable: false } },
    { label: 'a source whose replay seed has no room',
      source: { encryptionMode: 'plain', metadata: '{}' }, seed: { status: 'unavailable', reason: 'seed_budget_too_small' },
      expected: { type: 'error', code: 'spawn_failed', retryable: true, launchError: expect.objectContaining({
        kind: 'launch_error', code: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST }) } },
    { label: 'a source with unavailable owner metadata',
      source: { encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: '{"v":1}', ownerMetadata: null },
      seed: { status: 'seeded', seedDraft: 'Source dialog', dialog: [], summaryText: null, sourceCutoffSeqInclusive: 12,
        referencedSessionMediaWorkspacePaths: [] },
      expected: { type: 'error', code: 'spawn_failed', retryable: true, launchError: expect.objectContaining({
        kind: 'launch_error', code: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST, message: expect.any(String) }) } },
  ])('names why $label cannot continue in a new Session', async ({ source, seed, expected }) => {
    const defaultGet = vi.mocked(axios.get).getMockImplementation()!;
    vi.spyOn(axios, 'get').mockImplementation((url, options) => new URL(String(url)).pathname === '/v1/account/encryption/currentness'
      ? Promise.resolve({ status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) })
      : defaultGet(url, options));
    fetchSessionByIdCompat.mockResolvedValue({ share: null, machineId: 'machine-exact', ...source });
    resolveReplaySeedDraft.mockResolvedValue(seed);
    createSpawnedSession.mockResolvedValue({
      disposition: 'created',
      sessionId: 'must-not-exist',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
    });
    const creationKey = SessionCreationKeyV1Schema.parse('continue-unreadable-source');
    const deps = createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null }, sessionId: 'cli-global', mode: 'plain', ctx: null,
      sessionSpawnDirectTargetTransport: {
        machineId: 'machine-exact',
        prepare: vi.fn().mockResolvedValue({ ok: true, directory: '/repo', directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null }),
        spawnedSession: { spawn: vi.fn(), resolveSpawnSessionByNonce: vi.fn() },
      },
    });

    const result = await deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey,
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-exact' },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: 'source-session', forkPoint: { type: 'latest' }, continuation: true },
      actionCaller: { kind: 'host' },
    });

    expect(result).toEqual(expected);
    expect(SessionSpawnNewResultV1Schema.safeParse(result).success).toBe(true);
    expect(createSpawnedSession).not.toHaveBeenCalled();
  });

  it('omits source-local media when a direct child target is not the source machine', async () => {
    const v2Input = {
      creationKey: SessionCreationKeyV1Schema.parse('cross-machine-source-context'),
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: {
        kind: 'agent' as const,
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      },
      sourceContext: {
        v: 1 as const,
        kind: 'session_replay' as const,
        sourceSessionId: 'source-on-another-machine',
        forkPoint: { type: 'latest' as const },
      },
    };
    const prepare = vi.fn().mockResolvedValue({
      ok: true,
      directory: '/repo',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    fetchSessionByIdCompat.mockResolvedValue({ share: null, machineId: 'source-machine' });
    resolveReplaySeedDraft.mockResolvedValue({
      status: 'seeded',
      seedDraft: 'Source dialog',
      dialog: [],
      summaryText: null,
      sourceCutoffSeqInclusive: 12,
      referencedSessionMediaWorkspacePaths: ['/source-only/attachment.png'],
    });
    createSpawnedSession.mockResolvedValue({
      disposition: 'created',
      sessionId: 'sess-cross-machine-source-context',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'cli-global',
      mode: 'plain',
      ctx: null,
      sessionSpawnDirectTargetTransport: {
        machineId: 'machine-exact',
        prepare,
        spawnedSession: {
          spawn: vi.fn(),
          resolveSpawnSessionByNonce: vi.fn(),
        },
      },
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      ...v2Input,
      sessionCreationTag: deriveSessionCreationTagV1({
        callerCreationNamespace: 'user',
        creationKey: v2Input.creationKey,
      }),
      actionCaller: { kind: 'host' },
    })).resolves.toMatchObject({
      type: 'success',
      sessionId: 'sess-cross-machine-source-context',
    });

    const spawnArgs = createSpawnedSession.mock.calls[0]?.[0];
    expect(spawnArgs?.replaySeededCreation?.metadata).not.toHaveProperty('sessionMediaContinuityV1');
  });

  it('retains a prepared checkout when the source recipe cannot be resolved and current exclusive ownership is unproven', async () => {
    const realApprovals = await vi.importActual<typeof import('@/session/actions/approvals/artifactStore')>('@/session/actions/approvals/artifactStore');
    createCliApprovalsArtifactStore.mockReturnValue(realApprovals.createCliApprovalsArtifactStore({ credentials: {
      token: 'token', encryption: null,
    } }));
    const v2Input = {
      creationKey: SessionCreationKeyV1Schema.parse('configure-from-unreadable-source'),
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: {
        kind: 'agent' as const,
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      },
      sourceContext: {
        v: 1 as const,
        kind: 'session_replay' as const,
        sourceSessionId: 'source-session',
        forkPoint: { type: 'latest' as const },
      },
    };
    const rollbackCheckout = vi.fn().mockResolvedValue(undefined);
    const prepare = vi.fn().mockResolvedValue({
      ok: true,
      directory: '/repo/.dev/worktree/replay',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: {
        kind: 'git_worktree',
        finalDirectory: '/repo/.dev/worktree/replay',
        baseRef: null,
        branchMode: 'new',
        created: true,
      },
    });
    fetchSessionByIdCompat.mockResolvedValue({ share: null, machineId: 'machine-exact' });
    resolveReplaySeedDraft.mockResolvedValue({ status: 'unavailable' });
    // Historical direct-daemon adapters may still carry this callback. A
    // creation receipt no longer authorizes the Action owner to invoke it.
    const directTransport = {
      machineId: 'machine-exact',
      prepare,
      rollbackCheckout,
      spawnedSession: { spawn: vi.fn(), resolveSpawnSessionByNonce: vi.fn() },
    };
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'cli-global',
      mode: 'plain',
      ctx: null,
      sessionSpawnDirectTargetTransport: directTransport,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      ...v2Input,
      sessionCreationTag: deriveSessionCreationTagV1({
        callerCreationNamespace: 'user',
        creationKey: v2Input.creationKey,
      }),
      actionCaller: { kind: 'host' },
    })).resolves.toMatchObject({ type: 'error' });
    // Required semantics: an unresolvable source leaves the authoring draft
    // intact and commits nothing.
    expect(createSpawnedSession).not.toHaveBeenCalled();
    expect(rollbackCheckout).not.toHaveBeenCalled();
    expect(callExactMachineRpc.mock.calls.some(([call]) => call.method === RPC_METHODS.SCM_WORKTREE_REMOVE)).toBe(false);
  });

  it('never rolls back a reused checkout when pre-spawn source resolution fails', async () => {
    const realApprovals = await vi.importActual<typeof import('@/session/actions/approvals/artifactStore')>('@/session/actions/approvals/artifactStore');
    createCliApprovalsArtifactStore.mockReturnValue(realApprovals.createCliApprovalsArtifactStore({ credentials: {
      token: 'token', encryption: null,
    } }));
    fetchSessionByIdCompat.mockResolvedValue({ share: null, machineId: 'machine-exact' });
    resolveReplaySeedDraft.mockResolvedValue({ status: 'unavailable' });
    const creationKey = SessionCreationKeyV1Schema.parse('reused-unreadable-source');
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'cli-global',
      mode: 'plain',
      ctx: null,
      sessionSpawnDirectTargetTransport: {
        machineId: 'machine-exact',
        prepare: vi.fn().mockResolvedValue({
          ok: true,
          directory: '/repo/.dev/worktree/reused',
          directoryKind: 'path' as const, directoryCreationRequired: false,
          checkout: {
            kind: 'git_worktree',
            finalDirectory: '/repo/.dev/worktree/reused',
            baseRef: null,
            branchMode: 'existing',
            created: false,
          },
        }),
        spawnedSession: {
          spawn: vi.fn(),
          resolveSpawnSessionByNonce: vi.fn(),
        },
      },
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey,
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: {
        kind: 'agent',
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      },
      sourceContext: {
        v: 1,
        kind: 'session_replay',
        sourceSessionId: 'source-session',
        forkPoint: { type: 'latest' },
      },
      actionCaller: { kind: 'host' },
    })).resolves.toMatchObject({ type: 'error' });

    expect(callExactMachineRpc.mock.calls.some(([call]) => call.method === RPC_METHODS.SCM_WORKTREE_REMOVE)).toBe(false);
    expect(createSpawnedSession).not.toHaveBeenCalled();
  });

  it('routes another exact Machine through canonical creation without reusing the local direct transport', async () => {
    const prepare = vi.fn();
    const localSpawn = vi.fn();
    const localResolve = vi.fn();
    createSpawnedSession.mockResolvedValue({ disposition: 'created', sessionId: 'remote-session',
      organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'cli-global',
      mode: 'plain',
      ctx: null,
      sessionSpawnDirectTargetTransport: {
        machineId: 'machine-exact',
        prepare,
        spawnedSession: {
          spawn: localSpawn,
          resolveSpawnSessionByNonce: localResolve,
        },
      },
    });

    await expect(deps.sessionSpawnNew({
      creationKey: SessionCreationKeyV1Schema.parse('automation-run:run-1'),
      sessionCreationTag: deriveSessionCreationTagV1({
        callerCreationNamespace: 'automation:automation-1',
        creationKey: 'automation-run:run-1',
      }),
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'different-machine',
      },
      directory: { kind: 'path' as const, path: '/repo/direct' },
      organizationPlacement: { folderId: null, tagIds: [] },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      actionCaller: { kind: 'host' },
    })).resolves.toMatchObject({ type: 'success', sessionId: 'remote-session',
      executionTarget: { serverId: configuration.activeServerId, machineId: 'different-machine' } });

    expect(prepare).not.toHaveBeenCalled();
    expect(localSpawn).not.toHaveBeenCalled();
    expect(localResolve).not.toHaveBeenCalled();
    expect(createSpawnedSession).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'different-machine' }));
    expect(createSpawnedSession.mock.lastCall?.[0]).not.toHaveProperty('directTransport');
    expect(axios.get).toHaveBeenCalledWith(expect.stringContaining('/v1/machines/different-machine'), expect.any(Object));
    expect(callExactMachineRpc).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'different-machine',
      method: RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT }));
  });

  it('keeps the provenance-pinned V1 approval readable but refuses execution without immutable origin', async () => {
    // Current moving-predecessor grammar: remote-dev@f2a7083932fca91be5ace2437cbc330ee1c045be
    // still emits the pre-V2 flat Action shape. It remains history, but it
    // cannot establish the execution origin required for replay.
    const predecessorActionArgs = {
      tag: 'predecessor metadata label',
      agentId: 'codex',
      modelId: 'gpt-5',
      directory: '/workspace/project',
      machineId: 'machine-1',
      prompt: 'Inspect this repository.',
    } as const;
    let persistedApproval: ApprovalRequest | null = {
      v: 1,
      status: 'open',
      createdAtMs: 42,
      updatedAtMs: 42,
      createdBy: { surface: 'cli' },
      requestedSurface: 'cli',
      actionId: 'session.spawn_new',
      actionArgs: predecessorActionArgs,
      summary: 'Create session',
      serverId: configuration.activeServerId,
    };
    const approvalsGet = vi.fn(async (): Promise<ApprovalRequest | null> => persistedApproval);
    const approvalsUpdate = vi.fn(async ({ request }: Readonly<{ request: ApprovalRequest }>) => {
      persistedApproval = request;
      return { ok: true as const };
    });
    callMachineRpc.mockResolvedValue({
      ok: true,
      directory: '/workspace/project',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    createSpawnedSession.mockResolvedValue({
      disposition: 'created',
      sessionId: 'sess-predecessor',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
      session: { id: 'sess-predecessor' },
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
        credentialProvenance: 'stored_session',
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });
    const executor = createActionExecutor({
      ...deps,
      approvalsGet,
      approvalsUpdate,
    });

    const approvalDecision = await executor.execute('approval.request.decide', {
      artifactId: 'approval-remote-dev-1',
      decision: 'approve',
    }, { surface: 'cli', authority: 'present_user' });
    expect(approvalDecision, JSON.stringify(approvalDecision)).toMatchObject({
      ok: false, errorCode: 'approval_stale', effectAttempted: false,
    });

    expect(approvalsGet).toHaveBeenCalledWith({
      artifactId: 'approval-remote-dev-1',
      serverId: null,
    });
    expect(callMachineRpc).not.toHaveBeenCalled();
    expect(createSpawnedSession).not.toHaveBeenCalled();
    expect(persistedApproval).toMatchObject({ v: 1, status: 'approved', decision: { kind: 'approve' }, actionArgs: predecessorActionArgs });
    expect(persistedApproval).not.toHaveProperty('execution');
  });

  it('materializes a checkout on the exact target before correspondence and spawn', async () => {
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: SessionCreationKeyV1Schema.parse('create-checkout'),
    });
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/.dev/worktree/feature-session',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: {
        kind: 'git_worktree',
        finalDirectory: '/repo/.dev/worktree/feature-session',
        baseRef: 'main',
        branchMode: 'new',
      },
    });
    createSpawnedSession.mockResolvedValue({
      disposition: 'created',
      sessionId: 'sess-checkout',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
      session: { id: 'sess-checkout' },
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('create-checkout'),
      sessionCreationTag,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '~/repo' },
      checkoutCreationDraft: {
        kind: 'git_worktree',
        displayName: 'feature-session',
        baseRef: 'main',
        branchMode: 'new',
      },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      actionCaller: { kind: 'host' },
    })).resolves.toEqual(expect.objectContaining({
      type: 'success',
      disposition: 'created',
      sessionId: 'sess-checkout',
    }));

    expect(callExactMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine-exact',
      method: RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE,
      request: {
        directory: { kind: 'path', path: '~/repo' },
        sessionCreationTag,
        checkoutCreationDraft: {
          kind: 'git_worktree',
          displayName: 'feature-session',
          baseRef: 'main',
          branchMode: 'new',
        },
      },
    }));
    expect(createSpawnedSession).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/repo/.dev/worktree/feature-session',
      sessionCreationCorrespondence: expect.objectContaining({
        recipe: expect.objectContaining({
          execution: {
            machineId: 'machine-exact',
            directory: { kind: 'path' as const, path: '/repo/.dev/worktree/feature-session' },
          },
          checkout: {
            kind: 'git_worktree',
            finalDirectory: '/repo/.dev/worktree/feature-session',
            baseRef: 'main',
            branchMode: 'new',
          },
        }),
      }),
    }));
  });

  it('resolves a resumed Action attempt through its stable spawn nonce without submitting a second create', async () => {
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/exact',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    createSpawnedSession.mockResolvedValue({
      disposition: 'rejoined',
      sessionId: 'sess-resumed',
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
      session: { id: 'sess-resumed' },
    });
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: SessionCreationKeyV1Schema.parse('create-resume'),
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('create-resume'),
      sessionCreationTag,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      actionRequestId: 'resume-attempt-1',
      resumeActionRequest: true,
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({
      type: 'success',
      disposition: 'rejoined',
      sessionId: 'sess-resumed',
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      organizationPlacement: { folderId: null, tagIds: [] },
      initialInput: { status: 'notRequested' },
    });

    expect(createSpawnedSession).toHaveBeenCalledWith(expect.objectContaining({
      spawnNonce: expect.stringMatching(/^session\.spawn_new\.action:/u),
      resumeOnly: true,
    }));
  });

  it('preserves an admitted-but-unresolved spawn as pending with an unknown outcome', async () => {
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/exact',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: {
        kind: 'git_worktree',
        finalDirectory: '/repo/exact',
        baseRef: null,
        branchMode: 'new',
        created: true,
      },
    });
    const error = new Error('Timed out waiting for the child Session webhook');
    (error as Error & { code: string }).code = 'SESSION_WEBHOOK_TIMEOUT';
    createSpawnedSession.mockRejectedValue(error);
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: SessionCreationKeyV1Schema.parse('create-outcome-unknown'),
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('create-outcome-unknown'),
      sessionCreationTag,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({
      type: 'pending',
      retryWithSameCreationKey: true,
      outcome: 'unknown',
    });
    expect(callExactMachineRpc).not.toHaveBeenCalledWith(expect.objectContaining({
      method: RPC_METHODS.SCM_WORKTREE_REMOVE,
    }));
  });

  it('says what the Home refused when it turns a start away', async () => {
    mockPreparedMachineRpc({ ok: true, directory: '/repo/exact', directoryKind: 'path' as const, directoryCreationRequired: false, checkout: null });
    createSpawnedSession.mockRejectedValue(createHttpStatusError(403, 'Request failed with status 403', 'credential_scope_denied'));
    const creationKey = SessionCreationKeyV1Schema.parse('create-refused-by-home');
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null }, sessionId: 'sess-parent', mode: 'plain', ctx: null });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} }, creationKey,
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-exact' },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({ type: 'error', code: 'permission_denied', retryable: false,
      failureCause: { phase: 'session.spawn_new', errorClass: 'HttpStatusError', errorCode: 'credential_scope_denied', httpStatus: 403 } });
  });

  it.each([
    { reason: undefined, failureCause: undefined },
    { reason: 'folder_project_mismatch', failureCause: { phase: 'session.organization', errorClass: 'Error',
      errorCode: 'folder_project_mismatch', httpStatus: null } },
  ])('maps the exact terminal organization-placement refusal and its reason ($reason) without parsing message text', async ({ reason, failureCause }) => {
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/exact',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    const error = new Error('opaque daemon wording') as Error & {
      code: string;
      details: unknown;
    };
    error.code = SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED;
    error.details = {
      spawnResponse: {
        errorDetail: {
          kind: 'session_creation_organization_invalid',
          code: 'organization_invalid',
          ...(reason ? { reason } : {}),
        },
      },
    };
    createSpawnedSession.mockRejectedValue(error);
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: SessionCreationKeyV1Schema.parse('create-invalid-placement'),
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('create-invalid-placement'),
      sessionCreationTag,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      organizationPlacement: { folderId: 'folder-invalid', tagIds: [] },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({
      type: 'error',
      code: 'organization_invalid',
      retryable: false,
      ...(failureCause ? { failureCause } : {}),
    });
  });

  it('maps the exact terminal creation-correspondence conflict without parsing message text', async () => {
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/exact',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    const error = new Error('opaque daemon wording') as Error & {
      code: string;
      details: unknown;
    };
    error.code = SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED;
    error.details = {
      spawnResponse: {
        errorDetail: {
          kind: 'session_creation_correspondence_conflict',
          code: 'creation_conflict',
        },
      },
    };
    createSpawnedSession.mockRejectedValue(error);
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: SessionCreationKeyV1Schema.parse('create-correspondence-conflict'),
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('create-correspondence-conflict'),
      sessionCreationTag,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({
      type: 'error',
      code: 'creation_conflict',
      retryable: false,
    });
  });

  it('keeps a possibly admitted spawn pending when caller cancellation races its settlement', async () => {
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/exact',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    const controller = new AbortController();
    createSpawnedSession.mockImplementation(async () => {
      controller.abort();
      const error = new Error('Caller cancellation raced session-spawn submission') as Error & {
        code: string;
        details: { spawnNonce: string };
      };
      error.code = SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT;
      error.details = { spawnNonce: 'session.spawn_new.action:ambiguous' };
      throw error;
    });
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: SessionCreationKeyV1Schema.parse('create-cancellation-race'),
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('create-cancellation-race'),
      sessionCreationTag,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      actionCaller: { kind: 'host' },
      signal: controller.signal,
    })).resolves.toEqual({
      type: 'pending',
      retryWithSameCreationKey: true,
      outcome: 'unknown',
    });
  });

  it.each([
    { failure: Object.assign(new Error('Machine RPC call timeout'), { code: MACHINE_RPC_TIMEOUT_ERROR_CODE }), code: 'spawn_failed', retryable: true },
    { failure: createRpcCallError({ error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN }), code: 'permission_denied', retryable: false },
  ])('returns a typed preparation failure without claiming the target is offline: $code', async ({ failure, code, retryable }) => {
    callExactMachineRpc.mockRejectedValue(failure);
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: SessionCreationKeyV1Schema.parse('create-preparation-timeout'),
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    const result = await deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('create-preparation-timeout'),
      sessionCreationTag,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '~/repo' },
      checkoutCreationDraft: {
        kind: 'git_worktree',
        displayName: 'feature-timeout',
        baseRef: null,
      },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      actionCaller: { kind: 'host' },
    });
    expect(result, JSON.stringify(result)).toEqual({
      type: 'error', code, retryable,
      ...(code === 'spawn_failed' ? {
        launchError: { kind: 'launch_error', code: MACHINE_RPC_TIMEOUT_ERROR_CODE, rpcErrorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE,
          message: 'Target Machine RPC timed out.' },
        failureCause: { errorClass: 'Error', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE, httpStatus: null, phase: 'session.target_preparation' },
      } : {}),
    });
    expect(createSpawnedSession).not.toHaveBeenCalled();
  });

  it('projects a preparation RPC authentication failure as permission denied before spawning', async () => {
    callExactMachineRpc.mockRejectedValue(createAuthenticationHttpStatusError(401, 'Session creation requires authentication.'));
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: SessionCreationKeyV1Schema.parse('create-preparation-authentication-failure'),
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('create-preparation-authentication-failure'),
      sessionCreationTag,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({
      type: 'error',
      code: 'permission_denied',
      retryable: false,
    });
    expect(createSpawnedSession).not.toHaveBeenCalled();
  });

  it('fails closed when the exact target lacks the live session-spawn handler', async () => {
    mockPreparedMachineRpc({
      ok: true,
      directory: '/repo/exact',
      directoryKind: 'path' as const, directoryCreationRequired: false,
      checkout: null,
    });
    const error = new Error('The exact machine does not expose session spawning');
    (error as Error & { code: string }).code = SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE;
    createSpawnedSession.mockRejectedValue(error);
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: SessionCreationKeyV1Schema.parse('create-live-capability-negative'),
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey: SessionCreationKeyV1Schema.parse('create-live-capability-negative'),
      sessionCreationTag,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({
      type: 'error',
      code: 'incompatible_target',
      retryable: false,
      incompatibleTarget: { reason: 'daemon_rpc_unavailable' },
    });
  });

  it('fails closed for a mismatched server or unregistered qualified Agent target', async () => {
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: 'create-2',
    });
    const creationKey = SessionCreationKeyV1Schema.parse('create-2');
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });
    const base = {
      creationKey,
      sessionCreationTag,
      executionTarget: {
        serverId: 'different-server',
        machineId: 'machine-exact',
      },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      agentTarget: {
        kind: 'agent' as const,
        identity: {
          pluginId: PluginIdSchema.parse('happier.agent.codex'),
          localId: PluginContributionLocalIdSchema.parse('codex'),
        },
      },
      actionCaller: { kind: 'host' as const },
    };

    await expect(deps.sessionSpawnNew(base)).resolves.toEqual({
      type: 'error',
      code: 'target_unavailable',
      retryable: false,
    });
    expect(createSpawnedSession).not.toHaveBeenCalled();

    await expect(deps.sessionSpawnNew({
      ...base,
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-exact',
      },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'missing.plugin',
          localId: 'missing',
        },
      },
    })).resolves.toEqual({
      type: 'error',
      code: 'target_unavailable',
      retryable: false,
      failureCause: { errorClass: 'Error', errorCode: 'agent_contribution_unavailable', httpStatus: null, phase: 'session.agent_target' },
    });
    expect(createSpawnedSession).not.toHaveBeenCalled();
  });

  it('rejects an exact target without the persisted session-spawn capability before it can create a Session', async () => {
    machineOperationProtocolCapabilities = {
      capabilities: {},
      revision: 1,
    };
    const sessionCreationTag = deriveSessionCreationTagV1({
      callerCreationNamespace: 'user',
      creationKey: SessionCreationKeyV1Schema.parse('create-capability-negative'),
    });
    const credentials = {
      token: 'token',
      encryption: null,
    };
    const deps = createCliActionDeps({
      token: credentials.token,
      credentials,
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      creationKey: SessionCreationKeyV1Schema.parse('create-capability-negative'),
      sessionCreationTag,
      legacyMetadataLabel: 'predecessor metadata label',
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-incompatible',
      },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({
      type: 'error',
      code: 'incompatible_target',
      retryable: false,
      incompatibleTarget: { reason: 'session_spawn_protocol_unavailable' },
    });

    expect(axios.get).toHaveBeenCalledWith(expect.stringContaining('/v1/machines/machine-incompatible'),
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Bearer ${credentials.token}` }) }));
    expect(createSpawnedSession).not.toHaveBeenCalled();
  });

  it('requires Session-spawn V2 before dispatching a one-launch Saved Secret overlay', async () => {
    machineOperationProtocolCapabilities = {
      capabilities: { sessionSpawn: { protocolVersions: [1] } },
      revision: 1,
    };
    const credentials = {
      token: 'token',
      encryption: null,
    };
    const deps = createCliActionDeps({
      token: credentials.token,
      credentials,
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSpawnNew({
      creationKey: SessionCreationKeyV1Schema.parse('secret-overlay-capability-negative'),
      sessionCreationTag: deriveSessionCreationTagV1({
        callerCreationNamespace: 'user',
        creationKey: 'secret-overlay-capability-negative',
      }),
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-v1-only',
      },
      directory: { kind: 'path' as const, path: '/repo/exact' },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      profileId: 'profile-1',
      secretReferenceOverlay: {
        v: 1,
        bindings: {
          API_KEY: { ref: 'happier:shared-secret:v1:resource_1', revision: 2 },
        },
      },
      actionCaller: { kind: 'host' },
    })).resolves.toEqual({
      type: 'error',
      code: 'update_required',
      retryable: false,
      details: {
        kind: 'update_required',
        operation: 'session.spawn_new',
        component: 'daemon',
        reason: 'session_secret_reference_overlay_update_required',
      },
    });

    expect(createSpawnedSession).not.toHaveBeenCalled();
  });

  it('dispatches a session.message.send hook event after a successful send', async () => {
    sendSessionMessage.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      localId: 'local-1',
      waited: false,
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      rawSession: {
        machineId: 'machine-1',
        path: '/repo',
        metadata: {
          workspaceId: 'workspace-1',
        },
      },
      happyHomeDir: '/tmp/happier-home',
    });

    await expect(deps.sessionSendMessage({
      context: actionContext,
      sessionId: 'sess-1',
      message: 'Hello world',
      requestedAction: { v: 1, kind: 'steer_if_active' },
      timeoutSeconds: 30,
      permissionModeOverride: 'read_only',
      modelOverride: 'gpt-4o',
      providerConnectionId: ProviderConnectionIdSchema.parse('pc_work'),
      // A caller-retained durable identity must reach the send seam so a retry
      // rejoins the same pending input instead of queueing a second message.
      localId: 'retained-1',
    })).resolves.toEqual({ status: 'accepted', localId: 'local-1' });

    expect(sendSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
      credentials: expect.objectContaining({ token: 'token' }),
      serverId: configuration.activeServerId,
      idOrPrefix: 'sess-1',
      message: 'Hello world',
      requestedAction: { v: 1, kind: 'steer_if_active' },
      wait: false,
      timeoutMs: 30000,
      localId: 'retained-1',
      explicitMessageSend: true,
      permissionModeOverride: 'read_only',
      modelSelectionInput: {
        providerConnectionId: 'pc_work',
        modelId: 'gpt-4o',
      },
    }));
    expect(emitSessionLifecycleHookEvent).toHaveBeenCalledWith(expect.objectContaining({
      happyHomeDir: '/tmp/happier-home',
      eventId: 'session.message.send',
      happySessionId: 'sess-1',
      machineId: 'machine-1',
      cwd: '/repo',
      workspaceId: 'workspace-1',
      payload: {
        sessionId: 'sess-1',
        text: 'Hello world',
        source: 'user',
      },
    }));
  });

  it('sends with the exact Home feature snapshot the Session resolution is already bound to', async () => {
    sendSessionMessage.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      localId: 'local-1',
      waited: false,
    });
    const serverFeaturesSnapshot = {
      status: 'ready' as const,
      provenance: 'authenticated' as const,
      features: FeaturesResponseSchema.parse({
        features: {
          sessions: { enabled: true },
        },
        capabilities: {},
      }),
    };
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      resolveServerFeaturesSnapshot: async () => serverFeaturesSnapshot,
    });

    await expect(deps.sessionSendMessage({
      context: actionContext,
      sessionId: 'sess-1',
      message: 'Hello collective',
      requestedAction: { v: 1, kind: 'steer_if_active' },
    })).resolves.toEqual({ status: 'accepted', localId: 'local-1' });

    expect(sendSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
      idOrPrefix: 'sess-1',
      serverFeaturesSnapshot,
    }));
  });

  it('preserves an execution-run outcomeUnknown admission instead of converting it to an Action failure', async () => {
    sendSessionMessage.mockResolvedValue({
      ok: false,
      code: 'wait_failed',
      admissionResult: {
        status: 'outcomeUnknown',
        localId: 'run-input-1',
        code: 'session_input_turn_outcome_unknown',
      },
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSendMessage({
      context: actionContext,
      sessionId: 'sess-1',
      message: 'Run this',
      recipient: { kind: 'execution_run', runId: 'run-1' },
      localId: 'run-input-1',
      requestedAction: { v: 1, kind: 'steer_if_active' },
    })).resolves.toEqual({
      status: 'outcomeUnknown',
      localId: 'run-input-1',
      code: 'session_input_turn_outcome_unknown',
    });
    expect(sendSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
      recipient: { kind: 'execution_run', runId: 'run-1' },
      localId: 'run-input-1',
    }));
    expect(emitSessionLifecycleHookEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['failed', 'session_input_turn_failed'],
    ['cancelled', 'session_input_turn_cancelled'],
  ] as const)('preserves an exact execution-run %s settlement and admitted local id', async (status, code) => {
    sendSessionMessage.mockResolvedValue({
      ok: false,
      code: 'wait_failed',
      settlementResult: { status, localId: 'run-input-settled', code },
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionSendMessage({
      context: actionContext,
      sessionId: 'sess-1',
      message: 'Run this',
      recipient: { kind: 'execution_run', runId: 'run-1' },
      localId: 'run-input-settled',
      requestedAction: { v: 1, kind: 'steer_if_active' },
    })).resolves.toEqual({ status, localId: 'run-input-settled', code });
    expect(emitSessionLifecycleHookEvent).not.toHaveBeenCalled();
  });

  it('derives plugin admission identity and protected metadata from the host-stamped Action caller', async () => {
    sendSessionMessage.mockImplementation(async (request) => ({
      ok: true,
      sessionId: 'sess-1',
      localId: request.localId,
      waited: false,
      admissionResult: { status: 'accepted', localId: request.localId },
    }));
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      rawSession: {
        machineId: 'machine-1',
        path: '/repo',
        metadata: { workspaceId: 'workspace-1' },
      },
      happyHomeDir: '/tmp/happier-home',
    });
    const cancellation = new AbortController();

    const result = await deps.sessionSendMessage({
      context: actionContext,
      sessionId: 'sess-1',
      message: 'Forward this',
      requestedAction: { v: 1, kind: 'steer_if_active' },
      actionCaller: {
        kind: 'plugin',
        pluginId: 'acme.channels',
        contributionLocalId: 'inbound',
      },
      callerSurface: 'mcp',
      signal: cancellation.signal,
      idempotencyKey: 'message-42',
      source: {
        sourceRef: 'channel-7',
        sourceRevisionOrEpoch: 'message-42',
        remoteApprovalMaxScope: 'request',
        requestedPermissionCeiling: 'read-only',
        externalActor: { kind: 'human', displayNameSnapshot: 'Ada' },
        contentProvenance: 'forwarded',
      },
    });

    expect(result).toEqual({
      status: 'accepted',
      localId: expect.stringMatching(/^plugin-input-v1:[A-Za-z0-9_-]{43}$/u),
    });
    expect(sendSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
      signal: cancellation.signal,
      localId: expect.stringMatching(/^plugin-input-v1:[A-Za-z0-9_-]{43}$/u),
      inputAdmission: {
        provenance: {
          v: 1,
          kind: 'pluginSession',
          pluginId: 'acme.channels',
          contributionLocalId: 'inbound',
          surface: 'mcp',
          sourceRef: 'channel-7',
          sourceRevisionOrEpoch: 'message-42',
          externalActor: { kind: 'human', displayNameSnapshot: 'Ada' },
          contentProvenance: 'forwarded',
        },
        request: {
          v: 1,
          producer: 'pluginSession',
          caller: {
            kind: 'plugin',
            pluginId: 'acme.channels',
            contributionLocalId: 'inbound',
          },
          sourceAuthority: {
            mediatorPluginId: 'acme.channels',
            sourceRef: 'channel-7',
            sourceRevisionOrEpoch: 'message-42',
            remoteApprovalMaxScope: 'request',
          },
          permission: { requestedPermissionCeiling: 'read-only' },
        },
      },
    }));
    expect(emitSessionLifecycleHookEvent).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ source: 'plugin' }),
    }));
  });

  it('rejects a plugin global permission-mode override before it reaches protected Session persistence', async () => {
    sendSessionMessage.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      localId: 'unexpected',
      waited: false,
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-caller',
      mode: 'plain',
      ctx: null,
      rawSession: {
        machineId: 'machine-1',
        path: '/repo',
        metadata: { workspaceId: 'workspace-1' },
      },
    });

    await expect(deps.sessionSendMessage({
      context: actionContext,
      sessionId: 'sess-1',
      message: 'Forward this',
      requestedAction: { v: 1, kind: 'steer_if_active' },
      actionCaller: {
        kind: 'plugin',
        pluginId: 'acme.channels',
        contributionLocalId: 'inbound',
      },
      callerSurface: 'plugin',
      idempotencyKey: 'message-42',
      permissionModeOverride: 'yolo',
      source: {
        sourceRef: 'channel-7',
        sourceRevisionOrEpoch: 'message-42',
        remoteApprovalMaxScope: 'request',
        requestedPermissionCeiling: 'read-only',
      },
    })).resolves.toEqual({
      status: 'rejected',
      code: 'session_input_invalid',
    });
    expect(sendSessionMessage).not.toHaveBeenCalled();
  });

  it('dispatches session.message.send hooks with the resolved canonical session id when invoked by prefix', async () => {
    sendSessionMessage.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      localId: 'local-1',
      waited: false,
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      rawSession: {
        machineId: 'machine-1',
        path: '/repo',
      },
      happyHomeDir: '/tmp/happier-home',
    });

    await expect(deps.sessionSendMessage({
      context: { ...actionContext, serverIdentityId: 'home-prefix' },
      sessionId: 'sess',
      message: 'Hello world',
      requestedAction: { v: 1, kind: 'steer_if_active' },
      timeoutSeconds: 15,
    })).resolves.toEqual({ status: 'accepted', localId: 'local-1' });

    expect(sendSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
      credentials: expect.objectContaining({ token: 'token' }),
      serverId: configuration.activeServerId,
      serverIdentityId: 'home-prefix',
      idOrPrefix: 'sess',
      message: 'Hello world',
      requestedAction: { v: 1, kind: 'steer_if_active' },
      wait: false,
      timeoutMs: 15000,
      explicitMessageSend: true,
    }));
    expect(emitSessionLifecycleHookEvent).toHaveBeenCalledWith(expect.objectContaining({
      happyHomeDir: '/tmp/happier-home',
      eventId: 'session.message.send',
      happySessionId: 'sess-1',
      payload: {
        sessionId: 'sess-1',
        text: 'Hello world',
        source: 'user',
      },
    }));
  });

  it('dispatches session.message.send hooks with the resolved target session context', async () => {
    sendSessionMessage.mockResolvedValue({
      ok: true,
      sessionId: 'sess-target',
      localId: 'local-target',
      waited: false,
    });
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-target',
      rawSession: createSessionRecordFixture({
        id: 'sess-target',
        machineId: 'target-machine',
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ path: '/repo/target', machineId: 'target-machine', ...{
          workspaceId: 'target-workspace',
        } }),
      }),
      mode: 'plain',
      ctx: null,
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
      rawSession: {
        machineId: 'parent-machine',
        path: '/repo/parent',
        metadata: {
          workspaceId: 'parent-workspace',
        },
      },
      happyHomeDir: '/tmp/happier-home',
    });

    await expect(deps.sessionSendMessage({
      context: actionContext,
      sessionId: 'sess-target',
      message: 'Hello target',
      requestedAction: { v: 1, kind: 'steer_if_active' },
    })).resolves.toEqual({ status: 'accepted', localId: 'local-target' });

    expect(resolveSessionTransportContext).toHaveBeenCalledWith(expect.objectContaining({
      idOrPrefix: 'sess-target',
    }));
    expect(emitSessionLifecycleHookEvent).toHaveBeenCalledWith(expect.objectContaining({
      happySessionId: 'sess-target',
      machineId: 'target-machine',
      cwd: '/repo/target',
      workspaceId: 'target-workspace',
      payload: {
        sessionId: 'sess-target',
        text: 'Hello target',
        source: 'user',
      },
    }));
  });

  it('routes execution-run parent-session permission responses through session permission RPC', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      rawSession: createSessionRecordFixture({
        id: 'sess-1',
        agentState: JSON.stringify({
          requests: {
            'perm-1': {
              tool: 'Write',
              arguments: {
                executionRun: {
                  responseTarget: {
                    kind: 'execution_run_host_bridge',
                    sessionId: 'sess-1',
                    runId: 'run-1',
                    callId: 'call-1',
                    sidechainId: 'sidechain-1',
                    backendId: 'opencode',
                    runtimeKind: 'server',
                    providerRequestId: 'perm-1',
                  },
                },
              },
            },
          },
        }),
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ ...{} }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    executeExecutionRunAction.mockResolvedValue({ ok: true });
    callSessionRpc.mockResolvedValue({ ok: true });

    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
    });
    const sessionPermissionRespond = deps.sessionPermissionRespond;
    expect(sessionPermissionRespond).toBeTypeOf('function');

    await expect(sessionPermissionRespond!({
      sessionId: 'sess-1',
      decision: 'allow',
      requestId: 'perm-1',
      turnId: 'turn-perm-1',
    })).resolves.toEqual({ ok: true });

    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      token: 'token',
      sessionId: 'sess-1',
      method: 'sess-1:session.permission.respond',
      request: { id: 'perm-1', turnId: 'turn-perm-1', approved: true },
    }));
    expect(executeExecutionRunAction).not.toHaveBeenCalled();
  });

  it('routes an exact completed permission response to the canonical session handler for rejoin', async () => {
    const rawSession = {
      metadata: {},
      agentState: {
        requests: {},
        completedRequests: {
          'perm-done': {
            kind: 'permission',
            tool: 'Bash',
            status: 'approved',
          },
        },
      },
    };
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      rawSession,
      ctx: {
        encryptionKey: new Uint8Array([1, 2, 3, 4]),
        encryptionVariant: 'legacy',
      },
      mode: 'plain',
    });
    callSessionRpc.mockResolvedValue({ ok: true });

    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
    });

    await expect(deps.sessionPermissionRespond?.({
      sessionId: 'sess-1',
      decision: 'allow',
      requestId: 'perm-done',
    })).resolves.toEqual({ ok: true });

    expect(callSessionRpc).toHaveBeenCalledTimes(1);
    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      token: 'token',
      sessionId: 'sess-1',
      method: 'sess-1:session.permission.respond',
      request: { id: 'perm-done', approved: true },
    }));
    expect(rawSession.agentState).toEqual({
      requests: {},
      completedRequests: {
        'perm-done': {
          kind: 'permission',
          tool: 'Bash',
          status: 'approved',
        },
      },
    });
  });

  it('forwards a distinct completed permission response once for canonical conflict adjudication', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      rawSession: createSessionRecordFixture({
        id: 'sess-1',
        agentState: JSON.stringify({
          requests: {},
          completedRequests: {
            'perm-done': {
              kind: 'permission',
              tool: 'Bash',
              status: 'approved',
            },
          },
        }),
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ ...{} }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    callSessionRpc.mockResolvedValue({
      ok: false,
      errorCode: 'permission_request_not_found',
      errorMessage: 'permission_request_not_found',
      sessionId: 'sess-1',
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
    });

    await expect(deps.sessionPermissionRespond?.({
      sessionId: 'sess-1',
      decision: 'deny',
      requestId: 'perm-done',
    })).resolves.toEqual({
      ok: false,
      errorCode: 'permission_request_not_found',
      errorMessage: 'permission_request_not_found',
      sessionId: 'sess-1',
    });

    expect(callSessionRpc).toHaveBeenCalledTimes(1);
    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      token: 'token',
      sessionId: 'sess-1',
      method: 'sess-1:session.permission.respond',
      request: { id: 'perm-done', approved: false, decision: 'denied' },
    }));
  });

  it('stamps remote permission mediation from the host invocation context', async () => {
    const sessionId = 'c123456789012345678901234';
    const home = 'https://mediation.example.test';
    const transport = await vi.importActual<typeof import('@/session/services/resolveSessionTransportContext')>(
      '@/session/services/resolveSessionTransportContext');
    resolveSessionTransportContext.mockImplementation(transport.resolveSessionTransportContext);
    // Only HTTP and Session RPC are substituted; routing and codecs stay real.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url === `${home}/v1/account/encryption/currentness`) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      }
      if (url === `${home}/v2/sessions/${sessionId}`) {
        return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId,
          encryptionMode: 'plain', metadata: '{}', metadataLayoutVersion: 0 }) } };
      }
      throw new Error(`Unexpected mediation GET ${url}`);
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId,
      serverId: configuration.activeServerId,
      serverHttpBaseUrl: home,
      mode: 'plain',
      ctx: null,
      rawSession: { metadata: {} },
    });
    const remoteAction = deps.sessionPermissionRemoteAction;

    expect(remoteAction).toBeTypeOf('function');
    await expect(remoteAction!({
      actionId: 'session.permission.remote.pending.list',
      input: {
        sessionId,
        sourceRef: 'binding:ops',
        sourceRevisionOrEpoch: '42',
      },
      caller: {
        kind: 'plugin',
        pluginId: 'happier.channels',
        contributionLocalId: 'discord',
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'ownerMachineUnavailable',
      error: 'ownerMachineUnavailable',
    });

    const projection = { requests: [], truncated: false, nextCursor: null };
    callSessionRpc.mockResolvedValueOnce(projection);
    const executor = createActionExecutor(deps);
    await expect(executor.execute(
      'session.permission.remote.pending.list',
      {
        sessionId,
        sourceRef: 'binding:ops',
        sourceRevisionOrEpoch: '42',
      },
      {
        surface: 'plugin',
        actionCaller: {
          kind: 'plugin',
          pluginId: 'happier.channels',
          contributionLocalId: 'discord',
        },
      },
    )).resolves.toEqual({ ok: true, result: projection });
    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      method: `${sessionId}:session.permission.remote.pending.list`,
      authorityCeiling: 'account_automation',
      request: {
        v: 1,
        kind: 'targeted_action_rpc',
        target: { kind: 'session', sessionId },
        pluginCaller: { pluginId: 'happier.channels', contributionLocalId: 'discord' },
        input: { sessionId, sourceRef: 'binding:ops', sourceRevisionOrEpoch: '42' },
      },
    }));

    for (const [code, expected] of [
      ['target_unavailable', 'ownerMachineUnavailable'],
      [RPC_ERROR_CODES.FORBIDDEN, RPC_ERROR_CODES.FORBIDDEN],
    ] as const) {
      callSessionRpc.mockRejectedValueOnce(createRpcCallError({ error: code, errorCode: code }));
      await expect(executor.execute('session.permission.remote.pending.list', {
        sessionId, sourceRef: 'binding:ops', sourceRevisionOrEpoch: '42',
      }, {
        surface: 'plugin',
        actionCaller: { kind: 'plugin', pluginId: 'happier.channels', contributionLocalId: 'discord' },
      })).resolves.toMatchObject({ ok: false, errorCode: expected });
    }

    callSessionRpc.mockClear();
    const aborted = new AbortController();
    aborted.abort();
    await expect(remoteAction!({
      actionId: 'session.permission.remote.respond',
      input: {
        sessionId: 'sess-1',
        turnId: 'turn-request-1',
        requestId: 'request-1',
        sourceRef: 'binding:ops',
        sourceRevisionOrEpoch: '42',
        idempotencyKey: 'retry-1',
        actor: { namespace: 'discord', principalId: 'person-1' },
        decision: 'allow',
        scope: 'request',
      },
      caller: { kind: 'plugin', pluginId: 'happier.channels' },
      signal: aborted.signal,
    })).resolves.toEqual({ status: 'rejected', code: 'canceled' });
    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  it('carries the pending-projection keyset continuation to and from the Session permission owner', async () => {
    // The bounded projection is only reachable page by page. If this boundary
    // drops the continuation, the owner silently re-answers the first page
    // forever and a mediator holding custody for a later request can never
    // reach it — the starvation the keyset exists to remove, with no other
    // observable symptom.
    const abort = new AbortController();
    const list = vi.fn((params: Readonly<{ cursor?: string | null }>) => (
      params.cursor === 'page-1-end'
        ? {
          requests: [{ requestId: 'remote-32', turnId: 'turn-32', createdAtMs: 33, allowedScopes: ['request'] as const }],
          truncated: false,
          nextCursor: null,
        }
        : {
          requests: [{ requestId: 'remote-00', turnId: 'turn-00', createdAtMs: 1, allowedScopes: ['request'] as const }],
          truncated: false,
          nextCursor: 'page-1-end',
        }
    ));
    const dispose = registerCurrentSessionUiBinding({
      sessionId: 'sess-keyset',
      service: {} as never,
      signal: abort.signal,
      isCurrent: () => true,
      capabilities: {
        permissionHandler: {
          handleToolCall: vi.fn(),
          listMediatedPendingRequests: list,
        } as never,
        readPermissionMode: () => 'default',
      },
    });
    const remoteAction = createCliActionDeps({
      token: 'token',
      sessionId: 'sess-unrelated',
      mode: 'plain',
      ctx: null,
    }).sessionPermissionRemoteAction;
    expect(remoteAction).toBeTypeOf('function');

    try {
      await expect(remoteAction!({
        actionId: 'session.permission.remote.pending.list',
        input: {
          sessionId: 'sess-keyset',
          sourceRef: 'binding:ops',
          sourceRevisionOrEpoch: '42',
        },
        caller: { kind: 'plugin', pluginId: 'happier.channels', contributionLocalId: 'discord' },
      })).resolves.toEqual({
        requests: [{ requestId: 'remote-00', turnId: 'turn-00', createdAtMs: 1, allowedScopes: ['request'] }],
        truncated: false,
        nextCursor: 'page-1-end',
      });

      await expect(remoteAction!({
        actionId: 'session.permission.remote.pending.list',
        input: {
          sessionId: 'sess-keyset',
          sourceRef: 'binding:ops',
          sourceRevisionOrEpoch: '42',
          cursor: 'page-1-end',
        },
        caller: { kind: 'plugin', pluginId: 'happier.channels', contributionLocalId: 'discord' },
      })).resolves.toEqual({
        requests: [{ requestId: 'remote-32', turnId: 'turn-32', createdAtMs: 33, allowedScopes: ['request'] }],
        truncated: false,
        nextCursor: null,
      });
      expect(list.mock.calls.map(([params]) => params)).toEqual([
        { mediatorPluginId: 'happier.channels', sourceRef: 'binding:ops', sourceRevisionOrEpoch: '42' },
        { mediatorPluginId: 'happier.channels', sourceRef: 'binding:ops', sourceRevisionOrEpoch: '42', cursor: 'page-1-end' },
      ]);
    } finally {
      dispose();
      abort.abort();
    }
  });

  it('routes every remote mediation operation through only the exact current Session permission owner', async () => {
    const firstAbort = new AbortController();
    const secondAbort = new AbortController();
    const firstList = vi.fn(() => ({
      requests: [{ requestId: 'first-request', turnId: 'turn-first', createdAtMs: 1, allowedScopes: ['request'] as const }],
      truncated: true,
    }));
    const secondList = vi.fn(() => ({
      requests: [{ requestId: 'second-request', turnId: 'turn-second', createdAtMs: 2, allowedScopes: ['request'] as const }],
      truncated: false,
    }));
    const firstRespond = vi.fn<
      NonNullable<CurrentSessionCapabilityBinding['permissionHandler']>['respondToMediatedPendingPermission']
    >(async () => ({
      status: 'applied' as const,
      settlementId: 'settlement-1',
      requestId: 'first-request',
      decision: 'allow' as const,
      effect: { kind: 'allowOnce' as const },
    }));
    const firstUserActionAnswer = vi.fn(async () => ({
      status: 'applied' as const,
      requestId: 'question-request',
    }));
    const firstGrants = vi.fn(async () => ({
      grants: [],
      nextCursor: null,
    }));
    const firstRevoke = vi.fn(async () => ({
      status: 'revoked' as const,
      grantId: 'grant-1',
    }));
    let firstCurrent = true;
    const register = (
      signal: AbortSignal,
      isCurrent: () => boolean,
      permissionHandler: Readonly<Record<string, unknown>>,
    ) => (
      registerCurrentSessionUiBinding({
        sessionId: 'sess-mediated',
        service: {} as never,
        signal,
        isCurrent,
        capabilities: {
          permissionHandler: {
            handleToolCall: vi.fn(),
            ...permissionHandler,
          } as never,
          readPermissionMode: () => 'default',
        },
      })
    );
    const disposeFirst = register(firstAbort.signal, () => firstCurrent, {
      listMediatedPendingRequests: firstList,
      respondToMediatedPendingPermission: firstRespond,
      respondToMediatedPendingUserAction: firstUserActionAnswer,
      listMediatedPermissionGrants: firstGrants,
      revokeMediatedPermissionGrant: firstRevoke,
    });
    const deps = createCliActionDeps({
      token: 'token',
      sessionId: 'sess-unrelated',
      mode: 'plain',
      ctx: null,
    });
    const remoteAction = deps.sessionPermissionRemoteAction;
    expect(remoteAction).toBeTypeOf('function');
    const listInput = {
      actionId: 'session.permission.remote.pending.list' as const,
      input: {
        sessionId: 'sess-mediated',
        sourceRef: 'binding:ops',
        sourceRevisionOrEpoch: '42',
      },
      caller: {
        kind: 'plugin' as const,
        pluginId: 'happier.channels',
        contributionLocalId: 'discord',
      },
    };

    try {
      await expect(remoteAction!(listInput)).resolves.toEqual({
        requests: [{ requestId: 'first-request', turnId: 'turn-first', createdAtMs: 1, allowedScopes: ['request'] }],
        truncated: true,
      });
      expect(firstList).toHaveBeenCalledWith({
        mediatorPluginId: 'happier.channels',
        sourceRef: 'binding:ops',
        sourceRevisionOrEpoch: '42',
      });

      await expect(remoteAction!({
        actionId: 'session.permission.remote.respond',
        input: {
          sessionId: 'sess-mediated',
          turnId: 'turn-first',
          requestId: 'first-request',
          sourceRef: 'binding:ops',
          sourceRevisionOrEpoch: '42',
          idempotencyKey: 'retry-1',
          actor: { namespace: 'discord', principalId: 'person-1' },
          decision: 'allow',
          scope: 'request',
        },
        caller: listInput.caller,
      })).resolves.toEqual({
        status: 'applied',
        settlementId: 'settlement-1',
        requestId: 'first-request',
        decision: 'allow',
        effect: { kind: 'allowOnce' },
      });
      expect(firstRespond).toHaveBeenCalledWith({
        sessionId: 'sess-mediated',
        turnId: 'turn-first',
        requestId: 'first-request',
        sourceRef: 'binding:ops',
        sourceRevisionOrEpoch: '42',
        idempotencyKey: 'retry-1',
        actor: { namespace: 'discord', principalId: 'person-1' },
        decision: 'allow',
        scope: 'request',
        mediator: { pluginId: 'happier.channels', contributionLocalId: 'discord' },
      });

      await expect(remoteAction!({
        actionId: 'session.user_action.remote.answer',
        input: {
          sessionId: 'sess-mediated',
          turnId: 'turn-question',
          requestId: 'question-request',
          sourceRef: 'binding:ops',
          sourceRevisionOrEpoch: '42',
          answers: [{ questionIndex: 0, values: ['fast'] }],
        },
        caller: listInput.caller,
      })).resolves.toEqual({
        status: 'applied',
        requestId: 'question-request',
      });
      expect(firstUserActionAnswer).toHaveBeenCalledWith({
        sessionId: 'sess-mediated',
        turnId: 'turn-question',
        requestId: 'question-request',
        sourceRef: 'binding:ops',
        sourceRevisionOrEpoch: '42',
        answers: [{ questionIndex: 0, values: ['fast'] }],
        mediator: { pluginId: 'happier.channels', contributionLocalId: 'discord' },
      });

      await expect(remoteAction!({
        actionId: 'session.permission.remote.grants.list',
        input: { sessionId: 'sess-mediated', limit: 50, cursor: 'page-1' },
        caller: listInput.caller,
      })).resolves.toEqual({ grants: [], nextCursor: null });
      expect(firstGrants).toHaveBeenCalledWith({
        viewer: { kind: 'mediatorPlugin', pluginId: 'happier.channels' },
        limit: 50,
        cursor: 'page-1',
      });

      await expect(remoteAction!({
        actionId: 'session.permission.remote.grants.list',
        input: { sessionId: 'sess-mediated', limit: 1 },
        caller: { kind: 'host' },
      })).resolves.toEqual({ grants: [], nextCursor: null });
      expect(firstGrants).toHaveBeenLastCalledWith({
        viewer: { kind: 'host' },
        limit: 1,
      });

      await expect(remoteAction!({
        actionId: 'session.permission.remote.grants.revoke',
        input: { sessionId: 'sess-mediated', turnId: 'turn-first', requestId: 'first-request', grantId: 'grant-1' },
        caller: listInput.caller,
      })).resolves.toEqual({ status: 'revoked', grantId: 'grant-1' });
      expect(firstRevoke).toHaveBeenCalledWith({
        turnId: 'turn-first',
        requestId: 'first-request',
        grantId: 'grant-1',
        caller: { kind: 'mediatorPlugin', pluginId: 'happier.channels' },
      });

      await expect(remoteAction!({
        actionId: 'session.permission.remote.grants.revoke',
        input: { sessionId: 'sess-mediated', turnId: 'turn-first', requestId: 'first-request', grantId: 'grant-1' },
        caller: { kind: 'host' },
      })).resolves.toEqual({ status: 'revoked', grantId: 'grant-1' });
      expect(firstRevoke).toHaveBeenLastCalledWith({
        turnId: 'turn-first',
        requestId: 'first-request',
        grantId: 'grant-1',
        caller: { kind: 'host' },
      });

      let resolveStaleRespond: (result: MediatedPermissionResponse) => void = () => {
        throw new Error('stale response resolver was not initialized');
      };
      firstRespond.mockImplementationOnce(async () => await new Promise<MediatedPermissionResponse>((resolve) => {
        resolveStaleRespond = resolve;
      }));
      const staleResponse = remoteAction!({
        actionId: 'session.permission.remote.respond',
        input: {
          sessionId: 'sess-mediated',
          turnId: 'turn-first',
          requestId: 'first-request',
          sourceRef: 'binding:ops',
          sourceRevisionOrEpoch: '42',
          idempotencyKey: 'retry-stale',
          actor: { namespace: 'discord', principalId: 'person-1' },
          decision: 'allow',
          scope: 'request',
        },
        caller: listInput.caller,
      });
      expect(firstRespond).toHaveBeenCalledTimes(2);

      const disposeSecond = register(secondAbort.signal, () => true, {
        listMediatedPendingRequests: secondList,
      });
      firstCurrent = false;
      disposeFirst();

      resolveStaleRespond({
        status: 'applied',
        settlementId: 'settlement-stale',
        requestId: 'first-request',
        decision: 'allow',
        effect: { kind: 'allowOnce' },
      });
      await expect(staleResponse).resolves.toEqual({
        status: 'rejected',
        code: 'ownerMachineUnavailable',
      });

      await expect(remoteAction!(listInput)).resolves.toEqual({
        requests: [{ requestId: 'second-request', turnId: 'turn-second', createdAtMs: 2, allowedScopes: ['request'] }],
        truncated: false,
      });
      expect(firstList).toHaveBeenCalledTimes(1);
      expect(secondList).toHaveBeenCalledTimes(1);

      secondAbort.abort();
      await expect(remoteAction!(listInput)).resolves.toEqual({
        ok: false,
        errorCode: 'ownerMachineUnavailable',
        error: 'ownerMachineUnavailable',
      });

      const invocationAbort = new AbortController();
      invocationAbort.abort();
      await expect(remoteAction!({
        ...listInput,
        signal: invocationAbort.signal,
      })).resolves.toEqual({ ok: false, errorCode: 'canceled', error: 'canceled' });
      expect(secondList).toHaveBeenCalledTimes(1);

      disposeSecond();
    } finally {
      disposeFirst();
      firstAbort.abort();
      secondAbort.abort();
    }
  });

  it('fails explicit completed user-action request ids locally instead of acknowledging stale answers', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      rawSession: createSessionRecordFixture({
        id: 'sess-1',
        agentState: JSON.stringify({
          requests: {},
          completedRequests: {
            'question-done': {
              kind: 'user_action',
              tool: 'AskUserQuestion',
              status: 'approved',
            },
          },
        }),
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ ...{} }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    callSessionRpc.mockResolvedValue({ ok: true });

    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
    });

    await expect(deps.sessionUserActionAnswer?.({
      sessionId: 'sess-1',
      requestId: 'question-done',
      answers: [{ question: 'Continue?', values: ['Yes'] }],
    })).resolves.toEqual({
      ok: false,
      errorCode: 'permission_request_not_found',
      errorMessage: 'permission_request_not_found',
      sessionId: 'sess-1',
    });

    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  it.each([
    ['permission', 'sessionPermissionRespond', { decision: 'allow' }],
    ['user_action', 'sessionUserActionAnswer', { answers: [{ question: 'Continue?', values: ['Yes'] }] }],
  ] as const)('routes a trusted plugin answer to the current %s request through the live Session RPC', async (kind, depName, response) => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      rawSession: createSessionRecordFixture({
        id: 'sess-1',
        active: true,
        agentState: JSON.stringify({
          requests: {
            'owned-request': {
              kind,
              tool: kind === 'permission' ? 'Bash' : 'AskUserQuestion',
              arguments: {},
              owner: { kind: 'plugin', pluginId: 'plugin.owner', runtimeId: 'plugin.owner/actions/run' },
            },
          },
          completedRequests: {},
        }),
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ ...{} }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    callSessionRpc.mockResolvedValue({ ok: true });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      rawSession: { metadata: {} },
    });

    await expect(deps[depName]?.({
      sessionId: 'sess-1',
      requestId: 'owned-request',
      ...response,
    } as never)).resolves.toEqual({ ok: true });
    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-1',
      method: `sess-1:${kind === 'permission' ? 'session.permission.respond' : 'session.user_action.answer'}`,
      request: expect.not.objectContaining({ requesterPluginId: expect.anything() }),
    }));
  });

  it.each([
    ['permission', 'sessionPermissionRespond', { decision: 'allow' }],
    ['user_action', 'sessionUserActionAnswer', { answers: [{ question: 'Continue?', values: ['Yes'] }] }],
  ] as const)('routes a trusted plugin answer to its own %s request with caller cancellation', async (kind, depName, response) => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      rawSession: createSessionRecordFixture({
        id: 'sess-1',
        active: true,
        agentState: JSON.stringify({
          requests: {
            'owned-request': {
              kind,
              tool: kind === 'permission' ? 'Bash' : 'AskUserQuestion',
              arguments: {},
              owner: { kind: 'plugin', pluginId: 'plugin.caller', runtimeId: 'plugin.caller/actions/run' },
            },
          },
          completedRequests: {},
        }),
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ ...{} }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    callSessionRpc.mockResolvedValue({ ok: true });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      rawSession: { metadata: {} },
    });
    const signal = new AbortController().signal;

    await expect(deps[depName]?.({
      sessionId: 'sess-1',
      requestId: 'owned-request',
      signal,
      ...response,
    } as never)).resolves.toEqual({ ok: true });
    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-1',
      method: `sess-1:${kind === 'permission' ? 'session.permission.respond' : 'session.user_action.answer'}`,
      signal,
    }));
  });

  it('routes terminal composer clear through the live session RPC transport', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-remote',
      rawSession: createSessionRecordFixture({
        id: 'sess-remote',
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ ...{} }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    callSessionRpc.mockResolvedValue({ ok: true, status: 'cleared', sessionId: 'sess-remote' });

    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
    });

    await expect((deps as any).sessionTerminalComposerClear({
      sessionId: 'sess-remote',
      expectedStateAtMs: 42,
    })).resolves.toEqual({ ok: true, status: 'cleared', sessionId: 'sess-remote' });

    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      token: 'token',
      sessionId: 'sess-remote',
      method: 'sess-remote:session.terminalComposer.clear',
      request: {
        sessionId: 'sess-remote',
        expectedStateAtMs: 42,
      },
    }));
  });

  it('routes inactive session goal controls with the local machine id from settings', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-remote',
      rawSession: createSessionRecordFixture({
        id: 'sess-remote',
        machineId: 'target-machine',
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ path: '/remote/repo', machineId: 'target-machine' }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    routeSessionGoalControl.mockResolvedValue({ ok: true });

    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
      rawSession: {
        machineId: 'target-machine',
        metadata: { machineId: 'target-machine' },
      },
    });

    await expect(deps.sessionGoalGet?.({ sessionId: 'sess-remote' })).resolves.toEqual({ ok: true });

    expect(routeSessionGoalControl).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-remote',
      currentMachineId: 'local-machine',
    }));
  });

  it('delegates inactive usage-limit wait-resume controls to the exact target daemon', async () => {
    callMachineRpc
      .mockResolvedValueOnce({ ok: true, status: 'waiting', sessionId: 'sess-remote' })
      .mockResolvedValueOnce({ ok: true, status: 'cancelled', sessionId: 'sess-remote' });
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-remote',
      rawSession: createSessionRecordFixture({
        id: 'sess-remote',
        active: false,
        machineId: 'target-machine',
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ path: '/repo', machineId: 'target-machine' }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    callSessionRpc.mockResolvedValue({ ok: true, recovery: { status: 'waiting' } });

    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
      isUsageLimitRecoveryEnabled: async () => true,
    });

    await expect(deps.sessionUsageLimitWaitResumeEnable?.({
      sessionId: 'sess-remote',
      issueFingerprint: 'usage-limit:sess-remote:reset',
      resumePromptMode: 'off',
    })).resolves.toMatchObject({ ok: true, status: 'waiting', sessionId: 'sess-remote' });
    await expect(deps.sessionUsageLimitWaitResumeCancel?.({
      sessionId: 'sess-remote',
      issueFingerprint: 'usage-limit:sess-remote:reset',
      armedAtMs: 1,
      runtimeAuthRecoveryAttemptId: 'runtime-auth-attempt:exact-1',
    })).resolves.toEqual({ ok: true, status: 'cancelled', sessionId: 'sess-remote' });
    expect(callSessionRpc).not.toHaveBeenCalled();
    expect(callMachineRpc).toHaveBeenNthCalledWith(1, {
      credentials: expect.objectContaining({ token: 'token' }),
      machineId: 'target-machine',
      method: RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE,
      request: {
        sessionId: 'sess-remote',
        issueFingerprint: 'usage-limit:sess-remote:reset',
        resumePromptMode: 'off',
      },
    });
    expect(callMachineRpc).toHaveBeenNthCalledWith(2, {
      credentials: expect.objectContaining({ token: 'token' }),
      machineId: 'target-machine',
      method: RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL,
      request: {
        sessionId: 'sess-remote',
        issueFingerprint: 'usage-limit:sess-remote:reset',
        armedAtMs: 1,
        runtimeAuthRecoveryAttemptId: 'runtime-auth-attempt:exact-1',
      },
    });
    expect(routeSessionUsageLimitRecoveryWaitResumeEnable).not.toHaveBeenCalled();
    expect(routeSessionUsageLimitRecoveryWaitResumeCancel).not.toHaveBeenCalled();
  });

  it('fails closed on inactive target-machine mismatch without opening a local owner', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-remote',
      rawSession: createSessionRecordFixture({
        id: 'sess-remote',
        active: false,
        machineId: 'machine-raw',
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ machineId: 'machine-metadata' }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
      isUsageLimitRecoveryEnabled: async () => true,
    });

    await expect(deps.sessionUsageLimitCheckNow?.({ sessionId: 'sess-remote' })).resolves.toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'sess-remote',
      errorCode: 'session_usage_limit_recovery_control_target_machine_mismatch',
    });
    expect(callMachineRpc).not.toHaveBeenCalled();
    expect(routeSessionUsageLimitRecoveryCheckNow).not.toHaveBeenCalled();
  });

  it('reports an unavailable target daemon without falling back to local persistence', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-remote',
      rawSession: createSessionRecordFixture({
        id: 'sess-remote',
        active: false,
        machineId: 'target-machine',
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ machineId: 'target-machine' }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    callMachineRpc.mockRejectedValueOnce(new Error('daemon offline'));
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
      isUsageLimitRecoveryEnabled: async () => true,
    });

    await expect(deps.sessionUsageLimitCheckNow?.({ sessionId: 'sess-remote' })).resolves.toEqual({
      ok: false,
      status: 'session_unreachable',
      sessionId: 'sess-remote',
      errorCode: 'session_usage_limit_recovery_control_target_machine_unavailable',
    });
    expect(routeSessionUsageLimitRecoveryCheckNow).not.toHaveBeenCalled();
  });

  it('keeps independent non-daemon action compositions as daemon-RPC delegates', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-remote',
      rawSession: createSessionRecordFixture({
        id: 'sess-remote',
        active: false,
        machineId: 'target-machine',
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ machineId: 'target-machine' }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    callMachineRpc.mockResolvedValue({ ok: true, status: 'waiting', sessionId: 'sess-remote' });
    const createDeps = () => createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain' as const,
      ctx: null,
      isUsageLimitRecoveryEnabled: async () => true,
    });

    await createDeps().sessionUsageLimitCheckNow?.({ sessionId: 'sess-remote' });
    await createDeps().sessionUsageLimitCheckNow?.({ sessionId: 'sess-remote' });

    expect(callMachineRpc).toHaveBeenCalledTimes(2);
    expect(routeSessionUsageLimitRecoveryCheckNow).not.toHaveBeenCalled();
  });

  it('skips live execution-run list rpc for inactive resolved sessions', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-inactive',
      rawSession: createSessionRecordFixture({
        id: 'sess-inactive',
        active: false,
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ ...{} }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    listExecutionRuns.mockResolvedValue({ ok: true, data: { runs: [] } });

    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
    });

    await expect(deps.executionRunList('sess-inactive', { limit: 5 })).resolves.toEqual({
      ok: true,
      data: { runs: [] },
    });

    expect(listExecutionRuns).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-inactive',
      request: { limit: 5 },
      skipLiveRpc: true,
    }));
  });

  it.each([false, true])('delegates inactive or daemon-owned active usage-limit check-now through daemon RPC when active=%s', async (active) => {
    const realApprovals = await vi.importActual<typeof import('@/session/actions/approvals/artifactStore')>('@/session/actions/approvals/artifactStore');
    createCliApprovalsArtifactStore.mockImplementation(realApprovals.createCliApprovalsArtifactStore);
    callMachineRpc.mockResolvedValueOnce({ ok: true, status: 'ready', sessionId: 'sess-remote' });
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-remote',
      rawSession: createSessionRecordFixture({
        id: 'sess-remote',
        active,
        machineId: 'target-machine',
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ machineId: 'target-machine', ...(active ? { sessionUsageLimitRecoveryV1: {
          v: 1, status: 'waiting', resumePromptMode: 'standard',
          issueFingerprint: 'usage-limit:manual-check', armedAtMs: 1_000,
          resetAtMs: 5_000, nextCheckAtMs: 5_000, attemptCount: 0, maxAttempts: 3,
          lastProbeError: null, selectedAuth: { kind: 'native' },
          runtimeAuthRecoveryAttemptId: 'runtime-auth-attempt:manual-check',
        } } : {}) }),
      }),
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
      ctx: null,
      mode: 'plain',
    });

    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
      isUsageLimitRecoveryEnabled: async () => true,
    });

    await expect(deps.sessionUsageLimitCheckNow?.({
      sessionId: 'sess-remote',
      agentId: ' codex ',
      resumePromptMode: 'off',
    })).resolves.toEqual({ ok: true, status: 'ready', sessionId: 'sess-remote' });

    expect(callSessionRpc).not.toHaveBeenCalled();
    expect(callMachineRpc).toHaveBeenCalledWith({
      credentials: expect.objectContaining({ token: 'token' }),
      machineId: 'target-machine',
      method: RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW,
      request: { sessionId: 'sess-remote', agentId: 'codex', resumePromptMode: 'off' },
      serverUrl: undefined,
      ...(active ? { timeoutMs: null } : {}),
    });
    expect(routeSessionUsageLimitRecoveryCheckNow).not.toHaveBeenCalled();
  });

  it('keeps active usage-limit reset-credit consumption in runner SESSION RPC custody', async () => {
    callSessionRpc.mockResolvedValueOnce({ ok: true, status: 'waiting', sessionId: 'sess-remote' });
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-remote',
      rawSession: createSessionRecordFixture({
        id: 'sess-remote',
        active: true,
        machineId: 'target-machine',
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ path: '/repo', machineId: 'target-machine' }),
      }),
      ctx: null,
      mode: 'plain',
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
    });
    await updateMachineRegistration(() => ({ machineId: 'target-machine' }));

    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
      isUsageLimitRecoveryEnabled: async () => true,
    });

    await expect(deps.sessionUsageLimitConsumeResetCredit?.({
      sessionId: 'sess-remote',
      agentId: ' codex ',
      resumePromptMode: 'custom',
    })).resolves.toEqual({ ok: true, status: 'waiting', sessionId: 'sess-remote' });

    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-remote',
      method: `sess-remote:${SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT}`,
      request: {
        sessionId: 'sess-remote',
        agentId: 'codex',
        operation: 'consume_reset_credit',
        resumePromptMode: 'custom',
      },
    }));
    expect(callMachineRpc).not.toHaveBeenCalled();
    expect(routeSessionUsageLimitRecoveryCheckNow).not.toHaveBeenCalled();
  });

  it('normalizes usage-limit recovery action-deps authentication failures', async () => {
    const deps = createCliActionDeps({
      token: 'token',
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
      isUsageLimitRecoveryEnabled: async () => true,
    });

    await expect(deps.sessionUsageLimitCheckNow?.({
      sessionId: 'sess-remote',
    })).resolves.toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'sess-remote',
      errorCode: 'not_authenticated',
    });
    expect(resolveSessionTransportContext).not.toHaveBeenCalled();
  });

  it('normalizes usage-limit recovery action-deps transport failures', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: false,
      code: 'session_transport_unresolved',
      candidates: [{ sessionId: 'other-session' }],
    });

    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
      isUsageLimitRecoveryEnabled: async () => true,
    });

    await expect(deps.sessionUsageLimitWaitResumeEnable?.({
      sessionId: 'sess-remote',
    })).resolves.toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'sess-remote',
      errorCode: 'session_transport_unresolved',
    });
  });

  it('fails closed for usage-limit recovery controls when the feature is disabled', async () => {
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-current',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
      isUsageLimitRecoveryEnabled: async () => false,
    });

    await expect(deps.sessionUsageLimitWaitResumeEnable?.({
      sessionId: 'sess-remote',
    })).resolves.toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'sess-remote',
      errorCode: 'feature_disabled',
    });

    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  it('registers subagent watches through the bounded host watcher and returns the initial snapshot', async () => {
    const subagents = Object.freeze([
      {
        id: 'subagent-1',
        parentSessionId: 'sess-1',
        origin: 'plugin',
        kind: 'custom',
        status: 'running',
        createdAt: 1,
      },
    ]);
    const unsubscribe = vi.fn();
    hostSubagentStore.watch.mockImplementation((_args, onEvent) => {
      onEvent(Object.freeze({ kind: 'snapshot', subagents }));
      return Object.freeze({ unsubscribe });
    });

    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      rawSession: {
        metadata: {},
      },
    });

    await expect(deps.subagentsWatch?.({
      parentSessionId: 'sess-1',
      id: 'subagent-1',
    })).resolves.toEqual({
      kind: 'snapshot',
      subagents,
    });

    expect(hostSubagentStore.watch).toHaveBeenCalledWith({
      parentSessionId: 'sess-1',
      id: 'subagent-1',
    }, expect.any(Function));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(hostSubagentStore.list).not.toHaveBeenCalled();
  });

  it('derives mutating HostSubagentStore actors only from the stamped action caller', async () => {
    const store = createHostSubagentStore();
    hostSubagentStore.upsert.mockImplementation((args) => store.upsert(args));
    hostSubagentStore.updateStatus.mockImplementation((args) => store.updateStatus(args));
    hostSubagentStore.complete.mockImplementation((args) => store.complete(args));
    const deps = createCliActionDeps({
      token: 'token',
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-1',
      mode: 'plain',
      ctx: null,
      rawSession: { metadata: {} },
    });
    const executor = createActionExecutor({ ...deps, actionAutomations: createEmptyActionAutomationPort() });
    const owner = {
      kind: 'plugin' as const,
      pluginId: 'happier.agent.acme',
      contributionLocalId: 'acme.sample',
    };
    // Raw subagent mutations declare `surfaces: { rpc: true }` only, so the
    // Plugin Action surface is refused by the spec owner before any dep runs
    // (`actionExecutor.subagents.test.ts`). What this test owns is the CLI's
    // actor derivation, which reads only the STAMPED caller and never the
    // surface. No production path stamps a plugin `actionCaller` on `rpc`
    // today — `plugins/runtime/invocation/services/actions.ts` is the only
    // producer of a plugin caller and always pairs it with `surface:
    // 'plugin'` — so this case pins `deriveHostSubagentActor`'s contract, not
    // a reachable flow. The reachable production plugin write is
    // `session/subagents/pluginSubagentsService.ts`, which builds its own
    // plugin actor and never passes through this dep.
    const ownerContext = { surface: 'rpc' as const, actionCaller: owner };
    const input = {
      id: 'subagent-1',
      parentSessionId: 'sess-1',
      origin: 'agent' as const,
      kind: 'native' as const,
      agentRef: { agentId: 'acme.sample' },
    };

    await expect(executor.execute('sessions.subagents.upsert', input, ownerContext)).resolves.toMatchObject({
      ok: true,
      result: { id: 'subagent-1', status: 'pending' },
    });
    await expect(executor.execute('sessions.subagents.updateStatus', {
      id: 'subagent-1',
      parentSessionId: 'sess-1',
      status: 'running',
    }, ownerContext)).resolves.toMatchObject({
      ok: true,
      result: { id: 'subagent-1', status: 'running' },
    });
    await expect(executor.execute('sessions.subagents.complete', {
      id: 'subagent-1',
      parentSessionId: 'sess-1',
      status: 'completed',
    }, ownerContext)).resolves.toMatchObject({
      ok: true,
      result: { id: 'subagent-1', status: 'completed' },
    });

    expect(hostSubagentStore.upsert).toHaveBeenCalledWith({
      actor: { kind: 'plugin', pluginId: 'happier.agent.acme', agentId: 'acme.sample' },
      input,
    });
    expect(hostSubagentStore.updateStatus).toHaveBeenCalledWith({
      actor: { kind: 'plugin', pluginId: 'happier.agent.acme', agentId: 'acme.sample' },
      id: 'subagent-1',
      parentSessionId: 'sess-1',
      status: 'running',
    });
    expect(hostSubagentStore.complete).toHaveBeenCalledWith({
      actor: { kind: 'plugin', pluginId: 'happier.agent.acme', agentId: 'acme.sample' },
      id: 'subagent-1',
      parentSessionId: 'sess-1',
      status: 'completed',
    });

    await expect(executor.execute('sessions.subagents.updateStatus', {
      id: 'subagent-1',
      parentSessionId: 'sess-1',
      status: 'running',
    }, {
      surface: 'rpc',
      actionCaller: {
        kind: 'plugin',
        pluginId: 'happier.agent.peer',
        contributionLocalId: 'peer.sample',
      },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'subagent_write_forbidden',
      error: 'subagent_write_forbidden',
    });

    const rpcInput = {
      id: 'subagent-rpc',
      parentSessionId: 'sess-1',
      origin: 'plugin' as const,
      kind: 'custom' as const,
    };
    await expect(executor.execute('sessions.subagents.upsert', rpcInput, {
      surface: 'rpc',
    })).resolves.toEqual({
      ok: false,
      errorCode: 'subagent_write_forbidden',
      error: 'subagent_write_forbidden',
    });
    expect(hostSubagentStore.upsert).toHaveBeenLastCalledWith({
      actor: { kind: 'externalRpc' },
      input: rpcInput,
    });
  });
});

describe('Session initial-access spawn settlement', () => {
  it.each([
    ['recipient_key_unavailable', false],
    ['session_access_invalid_recipient_envelope', false],
    ['session_access_subject_not_found', false],
    ['session_data_key_unavailable', false],
    ['session_access_request_failed', true],
  ] as const)('preserves %s instead of collapsing it to spawn_failed', (code, retryable) => {
    expect(projectSessionInitialAccessEnvelopeHostErrorResult(
      new SessionInitialAccessEnvelopeHostError(code),
    )).toEqual({ type: 'error', code, retryable });
  });

  it('maps authentication to the existing permission denial and ignores unrelated errors', () => {
    expect(projectSessionInitialAccessEnvelopeHostErrorResult(
      new SessionInitialAccessEnvelopeHostError('not_authenticated', 401),
    )).toEqual({ type: 'error', code: 'permission_denied', retryable: false });
    expect(projectSessionInitialAccessEnvelopeHostErrorResult(new Error('unrelated'))).toBeNull();
  });

  it.each([
    'session_access_subject_ineligible',
    'session_access_external_sharing_requires_team_admin',
    'session_access_external_sharing_disabled',
    'session_access_authentication_required',
    'session_access_authentication_unavailable',
  ] as const)('preserves the server-proven %s result as terminal', (code) => {
    expect(projectSessionInitialAccessEnvelopeHostErrorResult(
      Object.assign(new Error(code), { code, retryable: false }),
    )).toEqual({ type: 'error', code, retryable: false });
  });

  it('preserves a validated physical-host code after the Machine RPC error boundary', () => {
    const error = Object.assign(new Error('Failed to spawn session'), {
      code: 'session_access_request_failed',
    });
    expect(projectSessionInitialAccessEnvelopeHostErrorResult(error)).toEqual({
      type: 'error',
      code: 'session_access_request_failed',
      retryable: true,
    });
  });

  it.each(['initial_access', 'initial_access_account_owned', 'ineligible_subjects', 'terminal_host'] as const)('carries %s through the real spawn dependency result', async (failure) => {
    const ineligibleSubjects = [{ kind: 'account' as const, accountId: 'reader' }];
    const birthError = failure === 'ineligible_subjects'
      ? readSessionInitialAccessServerError({ error: 'session_access_subject_ineligible', ineligibleSubjects }, 400)
      : null;
    const birthDetail = readSessionCreationTerminalSpawnErrorDetail(birthError);
    const birthRefusal = birthDetail ? buildSessionCreationTerminalSpawnErrorResult(birthDetail, birthError) : null;
    const realApprovals = await vi.importActual<typeof import('@/session/actions/approvals/artifactStore')>('@/session/actions/approvals/artifactStore');
    createCliApprovalsArtifactStore.mockReturnValue(realApprovals.createCliApprovalsArtifactStore({ credentials: {
      token: 'token', encryption: null,
    } }));
    const realCatalog = await vi.importActual<typeof import('@/agent/catalog/snapshot')>('@/agent/catalog/snapshot');
    readAgentCatalogSnapshot.mockImplementation(realCatalog.readAgentCatalogSnapshot);
    const realCreation = await vi.importActual<typeof import('@/session/services/createSpawnedSession')>(
      '@/session/services/createSpawnedSession',
    );
    createSpawnedSession.mockImplementation(realCreation.createSpawnedSession);
    lookupSessionsByTags.mockResolvedValue({ state: 'available', tags: [], sessions: [] });
    validateStoredAuthTokenAgainstActiveServer.mockResolvedValue({ state: 'valid', httpStatus: 200 });
    const spawn = vi.fn(async () => birthRefusal ?? ({
      success: false as const,
      error: 'Failed to spawn session',
      errorCode: failure.startsWith('initial_access') ? 'session_access_invalid_recipient_envelope' : 'SPAWN_FAILED',
      ...(failure === 'terminal_host' ? { errorDetail: {
        kind: 'terminal_host_unavailable' as const, host: 'herdr' as const, reason: 'installation_unavailable' as const,
      } } : {}),
    }));
    const deps = createCliActionDeps({
      token: 'token',
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: AccountSettingsSchema.parse({ memoryUpkeepInNewBots: false }) }),
      credentials: {
        token: 'token',
        encryption: null,
      },
      sessionId: 'sess-parent',
      mode: 'plain',
      ctx: null,
      sessionSpawnDirectTargetTransport: {
        machineId: 'machine-1',
        prepare: async () => ({
          ok: true,
          directory: '/repo',
          directoryKind: 'path' as const, directoryCreationRequired: false,
          checkout: null,
        }),
        spawnedSession: {
          spawn,
          resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
        },
      },
    });

    const creationKey = SessionCreationKeyV1Schema.parse('initial-access-repair');
    const identity = { bot: { kind: 'bot' as const }, createdAsBot: true as const };
    const managedCreation = { homeId: 'managed-home', managedId: 'managed-resource',
      controller: failure === 'initial_access_account_owned' ? undefined
        : { machineId: 'controller', installationId: 'installation' } };
    const managedProvider = { pluginId: 'custom.compute', localId: 'native' };
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: {
      id: managedCreation.managedId, homeId: managedCreation.homeId, custodianAccountId: 'owner',
      controller: managedCreation.controller, enrolledMachineId: 'machine-1', allocation: 'bound', creationState: 'active',
      launch: { provider: managedProvider, schemaVersion: 1, name: 'Retained resource', choices: {} },
      resource: { contributionRef: managedProvider, schemaVersion: 1, value: { resourceId: 'native-id' } },
      desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    } });
    const result = await deps.sessionSpawnNew({
      connectedServices: { v: 2, bindingsByServiceId: {} },
      creationKey,
      identity,
      memoryEnabled: false,
      managedCreation,
      sessionCreationTag: deriveSessionCreationTagV1({
        callerCreationNamespace: 'user',
        creationKey,
      }),
      executionTarget: {
        serverId: configuration.activeServerId,
        machineId: 'machine-1',
      },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: {
        kind: 'agent',
        identity: {
          pluginId: 'happier.agent.codex',
          localId: 'codex',
        },
      },
      initialAccess: {
        grants: [{
          subject: { kind: 'account', accountId: 'reader' },
          accessLevel: 'view',
          canApprovePermissions: false,
        }],
      },
      actionCaller: { kind: 'host' },
    });
    if (failure === 'ineligible_subjects') {
      expect(completeSpawnActionResult(result)).toEqual({
        ok: false,
        errorCode: 'session_access_subject_ineligible',
        error: 'session_access_subject_ineligible',
        details: { type: 'error', code: 'session_access_subject_ineligible', retryable: false, ineligibleSubjects },
      });
      return;
    }
    expect(result).toEqual(failure.startsWith('initial_access') ? {
      type: 'error',
      code: 'session_access_invalid_recipient_envelope',
      retryable: false,
    } : {
      type: 'error', code: 'incompatible_target', retryable: false,
      incompatibleTarget: { reason: 'terminal_host_unavailable' },
      terminalHostError: { kind: 'terminal_host_unavailable', host: 'herdr', reason: 'installation_unavailable' },
    });
    await expect(createSpawnedSession.mock.results.at(-1)?.value).rejects.toMatchObject({
      code: failure.startsWith('initial_access') ? 'session_access_invalid_recipient_envelope' : 'SPAWN_FAILED',
    });
    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn.mock.lastCall?.at(0)).toMatchObject({
      identity,
      memoryEnabled: false,
      sessionCreationCorrespondence: expect.objectContaining({
        recipe: expect.objectContaining({ identity, memoryEnabled: false, managedCreation }),
      }),
    });
    const wrongSource = await deps.sessionSpawnNew({ creationKey: SessionCreationKeyV1Schema.parse('wrong-managed-source'),
      connectedServices: { v: 2, bindingsByServiceId: {} },
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'wrong-managed-source' }),
      executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-1' },
      directory: { kind: 'path', path: '/repo' }, agentTarget: { kind: 'agent',
        identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, actionCaller: { kind: 'host' },
      managedCreation: { ...managedCreation, controller: { machineId: 'controller', installationId: 'claimed-installation' } },
    });
    expect(wrongSource).toMatchObject({ type: 'error', code: 'invalid_input', retryable: false });
    expect(spawn).toHaveBeenCalledOnce();
  });
});

describe('createCliActionDeps session lifecycle bindings', () => {
  const credentials = {
    token: 'token',
    encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
  };

  beforeEach(async () => {
    resolveSessionTransportContext.mockReset();
    callSessionRpc.mockReset();
    callExactMachineRpc.mockReset();
    callMachineRpc.mockReset();
    readSettings.mockReset();
    await updateMachineRegistration(() => ({ machineId: 'machine-current' }));
    // Resuming an inactive Session resolves its persisted Agent against the
    // one catalog projection, so this describe owns its own catalog state
    // instead of inheriting whatever another describe left on the mock.
    readAgentCatalogSnapshot.mockReset();
    const catalog = await vi.importActual<typeof import('@/agent/catalog/snapshot')>('@/agent/catalog/snapshot');
    readAgentCatalogSnapshot.mockImplementation(catalog.readAgentCatalogSnapshot);
  });

  function resolveSession(active = false, metadata: Record<string, unknown> = {}, rollbackEligibleTurnStarts?: number[]) {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'session-1',
      rawSession: createSessionRecordFixture({
        id: 'session-1',
        active,
        machineId: 'machine-source',
        seq: 17,
        ...(rollbackEligibleTurnStarts ? { rollbackEligibleTurnStarts } : {}),
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify({ path: '/repo', machineId: 'machine-source', ...metadata }),
      }),
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
      mode: 'plain',
      ctx: null,
    });
  }

  /**
   * `V2SessionRecord.metadata` is a STRING on the wire (plain JSON or
   * ciphertext) and `metadataLayoutVersion` selects shared-vs-legacy reading.
   * Owners that open OWNER metadata read through those two fields, so the
   * loose object above cannot exercise them; handoff source authority is one
   * such owner and gets the real record shape.
   */
  function resolveSessionWithStoredMetadata(
    active: boolean,
    metadata: Record<string, unknown>,
  ) {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'session-1',
      rawSession: createSessionRecordFixture({
        id: 'session-1',
        active,
        machineId: 'machine-source',
        seq: 17,
        encryptionMode: 'plain', metadataLayoutVersion: 0, ownerMetadata: null,
        metadata: JSON.stringify(metadata),
      }),
      accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
      mode: 'plain',
      ctx: null,
    });
  }

  function createDeps() {
    return createCliActionDeps({
      token: credentials.token,
      credentials,
      serverId: 'server-a',
      serverHttpBaseUrl: 'https://server-a.example.test',
      sessionId: 'session-current',
      mode: 'plain',
      ctx: null,
    });
  }

  it('routes inactive session.open through the canonical resume owner with host-stamped attempt identity', async () => {
    resolveSession(false, {
      machineId: 'machine-source',
      path: '/repo',
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
      claudeSessionId: 'provider-session-1',
    });
    callExactMachineRpc.mockResolvedValue({ type: 'success', sessionId: 'session-1' });
    const signal = new AbortController().signal;

    await expect(createDeps().sessionOpen({
      sessionId: 'session-1',
      serverId: 'server-a',
      actionRequestId: 'plugin-invocation-1:session.open:1',
      signal,
    }, { surface: 'cli', authority: 'present_user' })).resolves.toEqual({
      ok: true,
      status: 'opened',
      sessionId: 'session-1',
      serverId: 'server-a',
      address: { serverId: 'server-a', sessionId: 'session-1' },
    });

    expect(callExactMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
      credentials,
      machineId: 'machine-source',
      method: RPC_METHODS.SPAWN_HAPPY_SESSION,
      requireCurrentMachine: true,
      signal,
      request: expect.objectContaining({
        type: 'resume-session',
        sessionId: 'session-1',
        initialTranscriptAfterSeq: 17,
        runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
        executionAuthorization: {
          provenance: 'user_request',
          requestId: 'plugin-invocation-1:session.open:1',
        },
      }),
    }));
  });

  it('treats an already-active session.open as satisfied without spawning another runtime', async () => {
    resolveSession(true);

    await expect(createDeps().sessionOpen({ sessionId: 'session-1', serverId: 'server-a' }, { surface: 'cli', authority: 'present_user' }))
      .resolves.toEqual({
        ok: true,
        status: 'opened',
        sessionId: 'session-1',
        serverId: 'server-a',
        address: { serverId: 'server-a', sessionId: 'session-1' },
      });

    expect(callMachineRpc).not.toHaveBeenCalled();
  });

  it('does not re-resolve an exact session.open address through a different bound Home', async () => {
    resolveSession(true);
    const deps = createCliActionDeps({
      token: credentials.token,
      credentials,
      serverId: 'server-a',
      serverHttpBaseUrl: 'https://server-a.example.test',
      sessionId: 'session-current',
      mode: 'plain',
      ctx: null,
    });

    await expect(deps.sessionOpen({ sessionId: 'session-1', serverId: 'server-b' }, { surface: 'cli', authority: 'present_user' }))
      .resolves.toEqual({ ok: false, errorCode: 'session_not_found', error: 'session_not_found' });

    expect(resolveSessionTransportContext).not.toHaveBeenCalled();
    expect(callMachineRpc).not.toHaveBeenCalled();
  });

  it('routes fork and replay continuation through the canonical machine lifecycle RPC owner', async () => {
    const realApprovals = await vi.importActual<typeof import('@/session/actions/approvals/artifactStore')>('@/session/actions/approvals/artifactStore');
    createCliApprovalsArtifactStore.mockImplementation(realApprovals.createCliApprovalsArtifactStore);
    resolveSession(true);
    callMachineRpc
      .mockResolvedValueOnce({ ok: true, childSessionId: 'session-child' })
      .mockResolvedValueOnce({ type: 'success', sessionId: 'session-replayed' });
    const signal = new AbortController().signal;
    const deps = createDeps();

    await expect(deps.sessionFork({
      sessionId: 'session-1',
      forkPoint: { type: 'seq', upToSeqInclusive: 7 },
      strategy: 'replay',
      replaySummaryRunner: {
        v: 1,
        modelSelection: { agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }),
          providerConnectionId: null, modelId: 'default' },
        permissionMode: 'no_tools',
      },
      replayMaxSeedChars: 12_345,
      requestId: 'fork-request-1',
      signal,
    }))
      .resolves.toEqual({ ok: true, childSessionId: 'session-child' });
    const replayInput = {
      directory: '/repo',
      backendTarget: { kind: 'backend' as const, backendId: 'claude', sourceKind: 'built_in' as const },
      approvedNewDirectoryCreation: true,
      replay: { previousSessionId: 'session-1', strategy: 'recent_messages' as const },
      signal,
    };
    await expect(deps.sessionContinueWithReplay?.(replayInput))
      .resolves.toEqual({ type: 'success', sessionId: 'session-replayed' });

    expect(callMachineRpc.mock.calls).toEqual([
      [expect.objectContaining({
        credentials,
        machineId: 'machine-source',
        method: RPC_METHODS.SESSION_FORK,
        authorization: { kind: 'session.write', sessionId: 'session-1' },
        request: {
          v: 1,
          parentSessionId: 'session-1',
          forkPoint: { type: 'seq', upToSeqInclusive: 7 },
          strategy: 'replay',
          replaySummaryRunner: {
            v: 1,
            modelSelection: { agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }),
              providerConnectionId: null, modelId: 'default' },
            permissionMode: 'no_tools',
          },
          replayMaxSeedChars: 12_345,
          requestId: 'fork-request-1',
        },
        signal,
      })],
      [expect.objectContaining({
        credentials,
        machineId: 'machine-current',
        method: RPC_METHODS.SESSION_CONTINUE_WITH_REPLAY,
        authorization: { kind: 'session.write', sessionId: 'session-1' },
        request: expect.not.objectContaining({ signal: expect.anything() }),
        signal,
      })],
    ]);
  });

  it('rewinds an inactive historical turn only after the exact Session readiness receipt', async () => {
    resolveSession(false, {
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
      claudeSessionId: 'provider-session-1',
    }, [7]);
    const target = { type: 'before_user_message', userMessageSeq: 7 } as const;
    let ready = false;
    let admittedNonce: unknown;
    callExactMachineRpc.mockImplementation(async ({ method, request }) => {
      if (method === RPC_METHODS.SPAWN_HAPPY_SESSION) {
        expect(request).toMatchObject({ type: 'resume-session', sessionId: 'session-1', spawnNonce: expect.any(String) });
        admittedNonce = Reflect.get(request as object, 'spawnNonce');
        return { type: 'success', sessionId: 'session-1', spawnNonce: admittedNonce };
      }
      expect(method).toBe(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE);
      expect(request).toMatchObject({ spawnNonce: admittedNonce });
      ready = true;
      return { status: 'success', sessionId: 'session-1' };
    });
    callSessionRpc.mockImplementation(async ({ request }) => {
      if (!ready) return { ok: false, errorCode: 'method_not_available', errorMessage: 'Session is still starting' };
      expect(SessionRollbackRpcParamsSchema.parse(request)).toEqual({ v: 1, target });
      return { ok: true, target };
    });

    await expect(createDeps().sessionRollback({ sessionId: 'session-1', target })).resolves.toEqual({ ok: true, target });
  });

  it('passes the cause of a rewind refused by an absent runner through to the Action result', async () => {
    const { createRpcCallError, RPC_ERROR_MESSAGES } = await import('@happier-dev/protocol/rpcErrors');
    const [errorCode, error] = [RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE];
    const failureCause = { phase: 'rpc.session_runner', errorClass: 'RpcError', errorCode: 'session_runner_unavailable', httpStatus: null };
    resolveSession(true);
    const rewind = () => createDeps().sessionRollback({ sessionId: 'session-1', target: { type: 'latest_turn' } });
    callSessionRpc.mockRejectedValueOnce(createRpcCallError({ error, errorCode, effectAttempted: false, failureCause }));
    await expect(rewind()).resolves.toMatchObject({ ok: false, errorCode, effectAttempted: false, failureCause });
    // A method that really is missing keeps its own answer.
    callSessionRpc.mockRejectedValueOnce(createRpcCallError({ error, errorCode }));
    const missing = await rewind();
    expect(missing).toMatchObject({ ok: false, errorCode });
    expect(missing).not.toHaveProperty('failureCause');
  });

  it('refuses retained attached Run reads without verified Machine admission', async () => {
    resolveSession(false);
    const { ExternalActionExecutionAuthorizationV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
    const { EXECUTION_RUN_GET_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/actions/actionIds');
    const deps = createCliActionDeps({
      token: credentials.token, credentials, serverId: 'server-a', serverIdentityId: 'home',
      serverHttpBaseUrl: 'https://server-a.example.test', sessionId: 'session-current', mode: 'plain', ctx: null,
      externalActionMachineInstallationId: 'installation-source',
      machineActionDirectTargetTransport: {
        machineId: 'machine-source',
        invoke: async () => { throw new Error('A different Machine or installation cannot receive the read'); },
      },
    });
    callSessionRpc.mockResolvedValue({ ok: false, errorCode: 'permission_denied', error: 'Not admitted' });
    for (const [machineId, installationId] of [['machine-other', 'installation-source'], ['machine-source', 'installation-other']] as const) {
      const target = { kind: 'machine', machineId } as const;
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-root', binding: {
        accountId: 'requester', custodianAccountId: 'account-owner', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId: 'run-observation',
        machineId, installationId, target, requestEnvelopeDigest: 'a'.repeat(43),
      } });
      await expect(deps.executionRunGet?.('session-1', { runId: 'run-fixture' }, { runtimeAccountContext: {
        surface: 'cli', authority: 'present_user', actionRequestId: 'run-observation',
        externalActionExecutionAuthorization: authorization, externalActionTarget: target,
      } })).resolves.toMatchObject({ ok: false, code: 'permission_denied' });
    }
  });

  it.each([
    ['execution.run.get', false], ['execution.run.wait', false], ['execution.run.get', true], ['execution.run.wait', true],
  ] as const)('returns a finished attached Run from %s only to its requester (Session active: %s)', async (actionId, active) => {
    resolveSession(active);
    const { ExternalActionExecutionAuthorizationV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
    const { retainExecutionRunState } = await import('@/daemon/executionRunRegistry');
    const runId = `run-finished-${actionId}-${active}`;
    await retainExecutionRunState({
      runId, callId: 'call', sidechainId: 'side', sessionId: 'session-1', depth: 0, intent: 'agent', backendId: 'codex',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Work', permissionMode: 'read_only',
      retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
    }, undefined, { serverId: 'home', accountId: 'run-requester', machineId: 'machine-source', installationId: 'installation-source' });
    const deps = createCliActionDeps({
      token: credentials.token, credentials, serverId: 'server-a', serverIdentityId: 'home',
      serverHttpBaseUrl: 'https://server-a.example.test', sessionId: 'session-current', mode: 'plain', ctx: null,
      externalActionMachineInstallationId: 'installation-source',
      machineActionDirectTargetTransport: {
        machineId: 'machine-source', invoke: async () => { throw new Error('The installed receiver reads its own Run'); },
      },
    });
    callSessionRpc.mockResolvedValue({ ok: false, errorCode: 'execution_run_not_found', error: 'Execution run not found' });
    const read = async (accountId: string, lookupId: string) => {
      const target = { kind: 'machine', machineId: 'machine-source' } as const;
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-root', binding: {
        accountId, custodianAccountId: 'account-owner', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', serverIdentityId: 'home', actionId, requestId: 'run-observation',
        machineId: 'machine-source', installationId: 'installation-source', target, requestEnvelopeDigest: 'a'.repeat(43),
      } });
      const opts = { runtimeAccountContext: { surface: 'cli', authority: 'present_user', actionRequestId: 'run-observation',
        externalActionExecutionAuthorization: authorization, externalActionTarget: target,
        ...(active ? {} : { verifiedExternalActionRequester: { authorization, isCurrent: async () => true } }),
      } } as const;
      return actionId === 'execution.run.get' ? await deps.executionRunGet?.('session-1', { runId: lookupId }, opts)
        : await deps.executionRunWait?.('session-1', { runId: lookupId }, opts);
    };

    const missing = await read('other-requester', 'run-missing');
    expect(missing).toMatchObject({ ok: false, code: 'execution_run_not_found' });
    expect(await read('other-requester', runId)).toEqual(missing);
    expect(await read('run-requester', runId)).toMatchObject({ ok: true,
      [actionId === 'execution.run.get' ? 'data' : 'result']: { run: { runId, status: 'succeeded' } } });
  });

  it.each(['account-owner', 'foreign-requester'])('uses exact signed historical rewind admission for %s', async accountId => {
    resolveSession(false, {
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} }, claudeSessionId: 'provider-session-1',
    }, [7]);
    const { ExternalActionExecutionAuthorizationV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
    const { SESSION_ROLLBACK_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/actions/actionIds');
    const exactSession = { kind: 'session', sessionId: 'session-1' } as const;
    const machineAdmission = {
      actorAccountId: accountId, custodianAccountId: 'account-owner', machineId: 'machine-source',
      installationId: 'installation-source', role: 'manage', encryptionMode: 'plain',
    } as const;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'rollback-root', binding: {
      accountId: machineAdmission.actorAccountId, custodianAccountId: machineAdmission.custodianAccountId,
      authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
      serverIdentityId: 'home', actionId, requestId: 'rewind-request', machineId: machineAdmission.machineId,
      installationId: machineAdmission.installationId, target: exactSession, requestEnvelopeDigest: 'a'.repeat(43),
    } });
    const { authorizeMachineRpcRequest } = await import('@/api/machine/machineRpcAuthorization');
    const { createSpawnNewSessionLifecycleActionHandler } = await import('./lifecycle/createSpawnNewSessionLifecycleActionHandler');
    const { registerMachineSpawnSessionNonceRpcHandlers } = await import('@/api/machine/rpcHandlers.spawnSessionNonce');
    const rpc = new (await import('@/api/rpc/RpcHandlerManager')).RpcHandlerManager({
      scopePrefix: machineAdmission.machineId, encryptionMode: 'plain', logger: () => {},
      authorizeRequest: input => authorizeMachineRpcRequest(input, {
        machineId: machineAdmission.machineId, resolveInstallationId: () => machineAdmission.installationId,
        resolveCustodianAccountId: async () => machineAdmission.custodianAccountId, verifyMachineAdmission: async () => true,
      }),
    });
    let nonce: string | undefined;
    let ready = false;
    rpc.registerHandler(RPC_METHODS.SPAWN_HAPPY_SESSION, createSpawnNewSessionLifecycleActionHandler({
      serverId: 'server-a',
      awaitAgentSessionOpen: async ({ sessionId }) => ({
        status: 'opened', request: { kind: 'resume', sessionId, providerSessionId: 'provider-session-1', cwd: '/repo' },
      }),
      stopSession: async () => { throw new Error('The opened Agent must not be retired'); },
      spawnSession: async request => {
        expect(request.existingSessionId).toBe(exactSession.sessionId);
        expect(request.executionAuthorization).toBeUndefined();
        expect(request.requesterWorkAttributionV1?.accountId).toBe(accountId);
        nonce = request.spawnNonce;
        return { type: 'success', sessionId: exactSession.sessionId, spawnNonce: nonce };
      },
    }));
    registerMachineSpawnSessionNonceRpcHandlers({
      rpcHandlerManager: rpc,
      resolveSpawnSessionByNonce: async acceptedNonce => {
        expect(nonce).toEqual(expect.any(String));
        expect(acceptedNonce).toBe(nonce);
        ready = true;
        return { status: 'success', sessionId: exactSession.sessionId };
      },
    });
    callExactMachineRpc.mockResolvedValue({ ok: false, errorCode: 'FORBIDDEN', errorMessage: 'Signed Machine effect refused' });
    const target = { type: 'before_user_message', userMessageSeq: 7 } as const;
    callSessionRpc.mockImplementation(async ({ request }) => {
      expect(ready).toBe(true);
      expect(SessionRollbackRpcParamsSchema.parse(request)).toEqual({ v: 1, target });
      return { ok: true, target };
    });
    const deps = createCliActionDeps({
      token: credentials.token, credentials, serverId: 'server-a', serverIdentityId: 'home',
      serverHttpBaseUrl: 'https://server-a.example.test', sessionId: 'session-current', mode: 'plain', ctx: null,
      externalActionMachineInstallationId: machineAdmission.installationId,
      externalActionMachineRequestPrivateKey: new Uint8Array(64),
      machineActionDirectTargetTransport: { machineId: machineAdmission.machineId,
        invoke: (method, input, options) => rpc.invokeLocal(method, input, options) },
    });
    const response = await deps.sessionRollback({ sessionId: exactSession.sessionId, target }, {
      surface: 'cli', authority: 'present_user', actionRequestId: 'rewind-request',
      externalActionExecutionAuthorization: authorization, externalActionTarget: exactSession, machineAdmission,
      verifyMachineAdmissionCurrent: async () => true,
    });
    if (accountId === machineAdmission.custodianAccountId) {
      expect(response).toEqual({ ok: true, target });
    } else {
      expect(response).toMatchObject({ ok: false, errorCode: 'requester_session_custody_unavailable' });
      expect(nonce).toBeUndefined();
      expect(ready).toBe(false);
    }
  });

  it('refuses an unpublished rewind point without waking the Session', async () => {
    resolveSession(false, { runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} }, claudeSessionId: 'provider-session-1' }, [7]);
    await expect(createDeps().sessionRollback({
      sessionId: 'session-1', target: { type: 'before_user_message', userMessageSeq: 8 },
    })).resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect(callExactMachineRpc).not.toHaveBeenCalled();
    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  it('routes rollback and checkpoint actions through the canonical live Session RPC owner', async () => {
    resolveSession(true);
    callSessionRpc.mockResolvedValue({ ok: true });
    callSessionRpc.mockImplementationOnce(async ({ request }) => {
      const parsed = SessionRollbackRpcParamsSchema.safeParse(request);
      return parsed.success
        ? { ok: true, target: parsed.data.target }
        : { ok: false, errorCode: 'invalid_request', errorMessage: 'Invalid params' };
    });
    const signal = new AbortController().signal;
    const deps = createDeps();
    const codeRollbackRequest = {
      v: 1 as const,
      sessionId: 'session-1',
      turnId: 'turn-1',
      cwd: '/repo',
      codeMode: 'code_only_without_stash' as const,
      backupMode: 'happier_checkpoint_only' as const,
      expectedStartRef: 'refs/happier/checkpoints/session/turn-start/turn-1',
      expectedFinalRef: 'refs/happier/checkpoints/session/turn-final/turn-1',
      codeOnlyTranscriptDivergenceConfirmed: true,
    };

    const target = { type: 'before_user_message', userMessageSeq: 42 } as const;
    await expect(deps.sessionRollback({ sessionId: 'session-1', target, signal })).resolves.toEqual({
      ok: true,
      target,
    });
    await deps.checkpointCodeRollback?.({ request: codeRollbackRequest, signal });

    expect(callSessionRpc.mock.calls.map(([call]) => ({
      method: call.method,
      request: call.request,
      signal: call.signal,
    }))).toEqual([
      {
        method: `session-1:${SESSION_RPC_METHODS.SESSION_ROLLBACK}`,
        request: { v: 1, target },
        signal,
      },
      {
        method: `session-1:${SESSION_RPC_METHODS.SESSION_CHECKPOINT_CODE_ROLLBACK}`,
        request: codeRollbackRequest,
        signal,
      },
    ]);
  });

  it('host-stamps handoff source facts and routes only the high-level action to its source-machine owner', async () => {
    resolveSessionWithStoredMetadata(true, { path: '/repo' });
    callMachineRpc.mockResolvedValue({ handoffId: 'handoff-1' });
    const signal = new AbortController().signal;

    const deps = createDeps();
    const workspaceAction = {
      kind: 'relationship' as const,
      relationshipId: 'relationship-1',
      flushBeforeCommit: true,
    };
    await expect(deps.sessionHandoffStart?.({
      sessionId: 'session-1',
      targetMachineId: 'machine-target',
      targetPath: '/target/repo',
      targetSessionStorageMode: 'direct',
      workspaceAction,
      signal,
    })).resolves.toEqual({ handoffId: 'handoff-1' });

    expect(callMachineRpc).toHaveBeenCalledWith({
      credentials,
      machineId: 'machine-source',
      method: RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3,
      serverUrl: 'https://server-a.example.test',
      signal,
      timeoutMs: null,
      request: {
        sessionId: 'session-1',
        sourceMachineId: 'machine-source',
        targetMachineId: 'machine-target',
        sessionStorageMode: 'persisted',
        targetPath: '/target/repo',
        targetSessionStorageMode: 'direct',
        preferredTransportStrategies: ['direct_peer', 'server_routed_stream'],
        workspaceAction,
      },
    });
    expect(deps.sessionHandoffPrepareTarget).toBeUndefined();
    // AP-01 exposes same-job Resume; prepare/commit/abort remain private lifecycle phases.
    expect(deps.sessionHandoffPrepareTargetResume).toBeTypeOf('function');
    expect(deps.sessionHandoffStatusGet).toBeTypeOf('function');
    expect(deps.sessionHandoffCommit).toBeUndefined();
    expect(deps.sessionHandoffAbort).toBeUndefined();
  });

  /**
   * `sessionStorageMode` is stamped on the RPC that stops the source and tells
   * the target which storage to import into. A link that cannot be resolved has
   * no storage answer, and the read this path used returned the same `null` for
   * "no link" and "unusable link" — so an unusable link went out as `persisted`.
   */
  it('refuses to stamp a handoff start when the source link cannot be resolved', async () => {
    resolveSessionWithStoredMetadata(true, {
      path: '/repo',
      machineId: 'machine-source',
      externalSessionV1: {
        v: 1,
        agentId: 'codex',
        machineId: 'machine-source',
        remoteSessionId: 'remote-1',
        source: { kind: 'codexHome', home: 'user' },
        followStatusV1: { v: 1, status: 'not-a-status', updatedAtMs: 10 },
      },
    });
    const signal = new AbortController().signal;

    await expect(createDeps().sessionHandoffStart?.({
      sessionId: 'session-1',
      targetMachineId: 'machine-target',
      signal,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'linked_session_invalid',
      error: 'linked_session_invalid:canonical_invalid',
    });
    expect(callMachineRpc).not.toHaveBeenCalled();
  });
});
