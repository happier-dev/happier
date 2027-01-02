import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import axios from 'axios';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { withTempDir } from '@/testkit/fs/tempDir';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import fastify from 'fastify';
import Ajv from 'ajv';
import { z } from 'zod/mini';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { accountSettingsParse, deriveSessionCreationTagV1, FeaturesResponseSchema, normalizeActionsSettingsV1, projectSessionAccessCapabilitiesV1, SessionCreationCorrespondenceV1Schema, SessionInputRequestSchema, V2SessionByIdResponseSchema, V2SessionListResponseSchema, type AccountSettings } from '@happier-dev/protocol';
import { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { encrypt, decrypt, encodeBase64 } from '@/api/encryption';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { publishServerHttpRuntimeOrigin, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { enableExternalActionHttpBody } from '../../../server/sources/app/api/utils/externalActionHttpBody';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { createCurrentSessionProjectionRecordFixture, createSessionRecordFixture, createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { applyAcpSessionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { MACHINE_SECURITY_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { MachineSecurityInspectInputV1Schema } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';
import { projectMachineSecurity } from '@/machines/security/projectMachineSecurity';
import { createHappierMcpBridge } from '@/agent/runtime/createHappierMcpBridge';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { projectExecutablePluginToolCatalog } from '@/plugins/runtime/toolCatalog';
import { createCommittedContributedActionDefinitionLister, createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createDaemonPluginActionExecutor } from '@/session/actions/createDaemonPluginActionExecutor';
import { resolveRunnerMcpServers } from '@/mcp/runtime/resolveRunnerMcpServers';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ACTION_IDS, APPROVAL_REQUEST_GET_ACTION_ID_V1, ActionIdSchema, SESSION_UPDATE_POST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import * as daemonControlClient from '@/daemon/controlClient';
import { restartSessionRunnerOnCurrentRuntime } from '@/daemon/plannedRunnerRestart/restartSessionRunnerOnCurrentRuntime';
import { requestPlannedRunnerRestart } from '@/daemon/plannedRunnerRestart/requestPlannedRunnerRestart';
import type { TrackedSession } from '@/daemon/types';
import { ActionDiscoveryDefinitionV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { getActionSpec, PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { HappyMcpSessionClient } from './startHappyServer';
import { createSessionDaemonAuthorityFixture } from './runtime/sessionDaemonAuthority.testkit';
import { sessionMcpAgentTransport, sessionMcpTestTransport } from './runtime/sessionMcpClient.testkit';
import { SESSION_MCP_BEARER_ENV, SESSION_MCP_CONTEXT_FILE_ENV, supportsSessionMcpLocalTransport } from './runtime/sessionMcpLocalContext';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { configuration } from '@/configuration';
import { HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY, readCurrentRunnerAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createDaemonSessionAccountActionExecutor } from '@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createServerUrlServerFeaturesSnapshotStore } from '@/features/serverFeaturesSnapshotStore';
import { ApprovalRequestV2Schema, decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { deriveSessionMessageReplyReturnLocalIdV1, SessionMessageReplyReadResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { forEachJsonSchemaChild, type JsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { AgentModelsProbeObservationSchema, AgentConfigOptionsProbeObservationSchema } from '@happier-dev/protocol/capabilities';
import { readCompleteActionSpecV1, readHostActionDiscoveryDefinition, resolveActionCatalogSurfaceProjection } from '@happier-dev/protocol/actions/actionCatalog';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { registerExecutionRunHandlers } from '@/rpc/handlers/executionRuns';
import { createSessionRoleContext } from '@/session/roles/sessionRoleContext';
import { createRoleSourceReader } from '@/session/roles/roleSources';
import { createScopedRuntimeActionSettingsProvider } from '@/settings/scopedRuntimeActionSettingsProvider';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { compileActionCliFields, findCompiledActionCliCommand } from '@/cli/actions/compiledCommands';
import { parseActionCliInput, composeActionCliInput } from '@/cli/actions/parseCommandInput';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import type { AgentSessionRealtimeConversation, AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createRestrictedCurrentSessionListActionDependency } from '@/session/actions/sessionListActionDependency';
import { SessionListQueryResponseV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { registerAgentSessionRealtimeVoiceRpc } from '@/agent/runtime/session/realtime/registerAgentSessionRealtimeVoiceRpc';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1, type NativeRealtimeInputAdmissionV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import { dispatchCurrentAgentRuntimeDaemonServiceRequest } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { applyTrackedSessionTurnLifecycle } from '@/daemon/sessions/applyTrackedSessionTurnLifecycle';
import { withCodexNativeAttachFixture } from '../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support';
import { buildCodexAppServerConfigOverrides } from '../../../../packages/plugins/codex/src/agent/runtime/appServer/config/overrides';
import { createEventsFixture, createManualTranscriptFollowFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture } from '../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import { createClaudeAgentSdkTurnOperations } from '../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/session';
import { createClaudeUnifiedTerminalTurnOperations } from '../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/turnOperations';
import { createTurnRequester } from '@/agent/runtime/session/turn/turnRequester';
import { buildPiRpcArgs } from '../../../../packages/plugins/pi/src/agent/runtime/rpc/args';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { applyRunnerMcpSessionContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { withCodexEngine } from '@/testkit/engines/codex';
import { openSession } from '@/testkit/engines/host';

const env = process.env;

const getTestServerBinding = () => ({
  serverId: 'test-home',
  serverUrl: 'https://test-home.example.test',
} as const);

function installActionCatalogDaemonControlTransport(
  executor: NonNullable<Parameters<typeof createDaemonControlApp>[0]['externalActionApi']>['executor'],
) {
  const control = createDaemonControlApp({
    getChildren: () => [], machineId: 'machine-1', controlToken: 'catalog-control-token',
    stopSession: async () => ({ status: 'not_found' as const }),
    spawnSession: async () => { throw new Error('Unexpected Session spawn'); },
    requestShutdown: () => {}, onHappySessionWebhook: () => {},
    externalActionApi: {
      receivingCustody: testAccountActionCustody,
      currentServerId: getTestServerBinding().serverId, executor,
      verifyPat: async () => { throw new Error('Catalog transport does not verify PATs'); },
      resolveTarget: async () => ({ kind: 'machine' as const, machineId: 'machine-1' }),
    },
    pluginChangeService: {
      requestPluginChange: vi.fn(), decidePluginChange: vi.fn(),
      statusPluginChange: async () => ({ kind: 'expired' as const }),
      listPendingPluginChanges: async () => ({ changes: [] }), shutdown: async () => {},
    },
  });
  // Only daemon IPC is substituted. Keep the real control route and executor.
  vi.spyOn(daemonControlClient, 'requestDaemonPluginActionExecution').mockImplementation(async request => {
    const response = await control.inject({ method: 'POST', url: '/plugins/actions/execute',
      headers: { 'x-happier-daemon-token': 'catalog-control-token' }, payload: request });
    expect(response.statusCode).toBe(200);
    return response.json();
  });
  return control;
}

async function installAccountCatalogDaemonTransport(params: Readonly<{
  sessionId: string;
  readMetadata: () => Readonly<Record<string, unknown>> | null;
  isRecipient?: () => boolean;
  mode?: 'plain' | 'e2ee';
  serveAccountCatalog?: boolean;
  /** What this Home offers. The Session host and the daemon executor read the same answer. */
  features?: Parameters<typeof FeaturesResponseSchema.parse>[0];
  machineActionDirectTargetTransport?: Parameters<typeof createCliActionExecutorFromCredentials>[0]['machineActionDirectTargetTransport'];
}>) {
  const mode = params.mode ?? 'plain';
  const secret = new Uint8Array(32).fill(17);
  const credentials = { token: 'catalog-test-token', encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret } };
  const app = fastify();
  const restore = installAxiosFastifyAdapter({ app, origin: getTestServerBinding().serverUrl });
  let sessionReads = 0;
  app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode }));
  if (params.serveAccountCatalog) {
    app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.get('/v1/artifacts', async request => artifactListResponse(`http://localhost${request.url}`, []));
    app.get(ACP_CATALOG_ROWS_ROUTE_V1, async () => ({ status: 'absent' }));
    app.get<{ Params: { machineId: string } }>('/v1/machines/:machineId', async request => ({ machine: {
      id: request.params.machineId, kind: 'persistent', active: true, installationId: 'fixture-installation',
      installationPublicKey: Buffer.alloc(32, 19).toString('base64'), revokedAt: null, replacedByMachineId: null,
    } }));
  }
  app.get('/v2/sessions/:sessionId', async (_request, reply) => {
    sessionReads += 1;
    const metadata = params.readMetadata();
    if (!metadata) return reply.code(404).send({ error: 'not_found' });
    return { session: createSessionRecordFixture({ id: params.sessionId, encryptionMode: mode,
      share: params.isRecipient?.() ? { accessLevel: 'admin', canApprovePermissions: true } : null,
      metadata: mode === 'plain' ? JSON.stringify(metadata) : encodeBase64(encrypt(secret, 'legacy', metadata)),
    }) };
  });
  const serverFeaturesSnapshot = { status: 'ready' as const, provenance: 'authenticated' as const,
    features: FeaturesResponseSchema.parse(params.features ?? { features: {}, capabilities: {} }) };
  const executor = createCliActionExecutorFromCredentials({
    credentials, serverId: getTestServerBinding().serverId, serverApiUrl: getTestServerBinding().serverUrl,
    pluginActionExecutionOwner: 'current_process',
    listContributedActionDefinitions: createCommittedContributedActionDefinitionLister(),
    invokeContributedAction: createCommittedContributedActionInvoker({
      acquireRuntimeRegistryLease: () => pluginReloadController.acquireRuntimeRegistry() }),
    ...(params.machineActionDirectTargetTransport ? { machineActionDirectTargetTransport: params.machineActionDirectTargetTransport } : {}),
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
    resolveServerFeaturesSnapshot: async () => serverFeaturesSnapshot,
  });
  const registryLease = await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: () =>
    resolveExecutablePluginRuntimeRegistry({ contributes: params.machineActionDirectTargetTransport
      ? getResolvedContributionRegistry() : createResolvedContributionRegistry({}), pluginIds: [] }) });
  await registryLease.release();
  const control = installActionCatalogDaemonControlTransport(executor);
  return { executor, credentials, serverFeaturesSnapshot, getSessionReads: () => sessionReads, close: async () => {
    restore(); await control.close(); await app.close();
  } };
}

const catalogHostTurn = {
  getWorkDepth: () => 0,
  getHostTurnWorkDepth: (turnId: string) => turnId === 'catalog-turn' ? 0 : undefined,
  getActiveTurnPermissionWitness: () => ({ turnId: 'catalog-turn',
    causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const } }),
};

function createProductionSessionDaemonExecutor(credentials: Parameters<typeof createCliActionExecutorFromCredentials>[0]['credentials'],
  createExecutor?: Parameters<typeof createDaemonSessionAccountActionExecutor>[0]['createExecutor'],
  catalogMode?: 'plain' | 'e2ee') {
  return createDaemonSessionAccountActionExecutor({
    serverId: getTestServerBinding().serverId, serverHttpBaseUrl: getTestServerBinding().serverUrl,
    token: credentials.token, credentials, machineId: 'machine-1',
    ...(catalogMode ? { readAccountEncryptionMode: async (signal?: AbortSignal) => {
      const { readAccountEncryptionCurrentnessForRead } = await import('@/api/client/accountEncryptionCurrentnessObservation');
      return (await readAccountEncryptionCurrentnessForRead({ credentials, token: credentials.token,
        serverBaseUrl: getTestServerBinding().serverUrl, signal })).mode;
    } } : {}),
    // Home authorization issuance is the remote boundary. The production daemon
    // and credentialed executor consume its strict, request-bound result.
    prepareExternalActionAuthorization: async ({ operation, sessionActionOrigin }) => {
      const target = operation.actionId === 'session.title.set'
        ? { kind: 'session' as const, sessionId: sessionActionOrigin.caller.sessionId }
        : { kind: 'machine' as const, machineId: 'machine-1' };
      return { target, authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-home-authorization', binding: {
        accountId: 'account-1', authentication: { kind: 'account', tokenEpoch: 0 },
        serverIdentityId: 'srv_test-home', machineId: 'machine-1', custodianAccountId: 'account-1', installationId: 'fixture-installation',
        actionId: operation.actionId, requestId: operation.requestId, target, accountEncryptionMode: catalogMode ?? 'plain',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: operation.requestId, target, input: operation.input })),
        sessionActionOrigin, sessionActionSource: { machineId: 'machine-1', installationId: 'fixture-installation' },
      } }) };
    },
    createExecutor: createExecutor ?? ((getCurrentTurnWorkDepth, isCallerCurrent) => createCliActionExecutorFromCredentials({
      credentials, serverId: getTestServerBinding().serverId, serverApiUrl: getTestServerBinding().serverUrl,
      getCurrentTurnWorkDepth, readCredentials: async () => await isCallerCurrent() ? credentials : null,
    })),
  });
}

afterAll(async () => { await pluginReloadController.shutdown(); });

function hostClient(sessionId: string, overrides: Partial<HappyMcpSessionClient> = {}): HappyMcpSessionClient {
  return {
    sessionId,
    getServerBinding: getTestServerBinding,
    rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
    updateMetadata() {},
    getMetadataSnapshot: () => createTestMetadata(),
    ...catalogHostTurn,
    ...overrides,
  };
}

/** Agents are not offered a tool of its own for choices; they find the Action and run it with action_execute. */
function resolveOptions(input: Record<string, unknown>) {
  return { name: 'action_execute', arguments: { actionId: 'action.options.resolve', input } };
}

async function withMcpClient(runtime: ReturnType<typeof createHappierMcpServer>, run: (client: Client) => Promise<void>) {
  const client = new Client({ name: 'session-mcp-contract-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await runtime.mcp.connect(serverTransport);
    await client.connect(clientTransport);
    await run(client);
  } finally {
    await client.close();
    await runtime.mcp.close();
  }
}

async function withTitleHost(
  sessionId: string,
  getAccountSettings: () => AccountSettings,
  run: (fixture: Readonly<{
    runtime: ReturnType<typeof createHappierMcpServer>;
    readSharedMetadata: () => unknown;
    persistedWrites: () => number;
    refuseSessionRead: () => void;
    localWrites: () => number;
    daemonOperations: () => readonly Parameters<Parameters<typeof createSessionDaemonAuthorityFixture>[0]['execute']>[0][];
    daemon: Awaited<ReturnType<typeof createSessionDaemonAuthorityFixture>>;
  }>) => Promise<void>,
  clientOverrides: Partial<HappyMcpSessionClient> = {},
  /** `protected` is a native Session's own host: no credentials and no lent Session reader. */
  authority: 'session' | 'account' | 'protected' = 'session',
  clientActionExecute?: import('@happier-dev/protocol').ActionExecutorDeps['clientActionExecute'],
  controlRoute?: Parameters<typeof createSessionDaemonAuthorityFixture>[0]['controlRoute'],
) {
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`, encryption: null };
  const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
    metadata: createTestMetadata(), agentState: null });
  let metadata = fields.sharedMetadata.ciphertext;
  let ownerMetadata = fields.ownerMetadata;
  let metadataVersion = 1;
  let agentStateVersion = 0;
  let writes = 0;
  let localWrites = 0;
  let sessionReadRefused = false;
  const app = fastify();
  // Home's real ingress restores signed reads carried as POST before routing.
  enableExternalActionHttpBody(app.withTypeProvider());
  const restore = installAxiosFastifyAdapter({ app, origin: getTestServerBinding().serverUrl });
  app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
  app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: getAccountSettings() }, version: 1 }));
  app.get(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, async () => ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }));
  app.get('/v1/artifacts', async request => artifactListResponse(`http://localhost${request.url}`, []));
  app.get(ACP_CATALOG_ROWS_ROUTE_V1, async () => ({ status: 'absent' }));
  app.get('/v2/sessions', async () => V2SessionListResponseSchema.parse({ sessions: [], nextCursor: null, hasNext: false }));
  app.post('/v2/sessions/query', async () => SessionListQueryResponseV1Schema.parse({ sessions: [],
    nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false }));
  // A signed metadata write can read its addressed Session but cannot perform an Account selector scan.
  app.post('/v2/sessions/lookup-by-tags', async (_request, reply) => reply.code(403).send({
    error: 'action_forbidden', authorizationRefusal: 'verification_purpose',
  }));
  app.get<{ Params: { sessionId: string } }>('/v2/sessions/:sessionId', async (request, reply) => {
    if (sessionReadRefused && request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]) return reply.code(403).send({
      error: 'action_forbidden', authorizationRefusal: 'verification_purpose',
    });
    if (request.params.sessionId !== sessionId) return reply.code(404).send({ error: 'Session not found' });
    return V2SessionByIdResponseSchema.parse({ session: createSessionRecordFixture({ id: sessionId,
      encryptionMode: 'plain', metadataLayoutVersion: 1, metadata, ownerMetadata, metadataVersion, agentStateVersion, share: null,
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    }) });
  });
  app.patch('/v2/sessions/:sessionId', async request => {
    const patch = SessionMetadataTuplePatchV1Schema.parse(request.body);
    if (patch.mode !== 'owner') throw new Error('Expected an owner metadata tuple');
    expect(patch.sharedMetadata.expectedVersion).toBe(metadataVersion);
    expect(patch.expectedOwnerMetadata).toEqual(ownerMetadata);
    metadata = patch.sharedMetadata.ciphertext;
    ownerMetadata = patch.ownerMetadata;
    writes += 1;
    return SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
      sharedMetadata: { version: ++metadataVersion }, agentState: { version: ++agentStateVersion } });
  });
  // Home persistence and the daemon are external boundaries. The actual Action
  // policy, title mutation, envelope projection and HTTP CAS remain real.
  // Imported after the describe's module reset so the harness, Home base-URL scope and Session HTTP owner share one module graph.
  const { createCliActionExecutorHarness } = await import('@/session/actions/createCliActionExecutorHarness');
  const { executor } = createCliActionExecutorHarness({ token: credentials.token, credentials, sessionId,
    mode: 'plain', ctx: null, serverId: getTestServerBinding().serverId, serverHttpBaseUrl: getTestServerBinding().serverUrl,
    serverIdentityId: 'srv_test-home', externalActionMachineInstallationId: 'fixture-installation',
    externalActionMachineRequestPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(29)).secretKey,
    actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1(getAccountSettings().actionsSettingsV1) },
  }, clientActionExecute ? { clientActionExecute } : undefined);
  const control = installActionCatalogDaemonControlTransport(executor);
  const execute = createProductionSessionDaemonExecutor(credentials, () => executor);
  const daemonOperations: Parameters<Parameters<typeof createSessionDaemonAuthorityFixture>[0]['execute']>[0][] = [];
  const { projectRequesterAgentStartPolicyV1 } = await import('@/daemon/sessionEncryption/requesterAgentStartPolicy');
  const daemon = await createSessionDaemonAuthorityFixture({ sessionId, ...(controlRoute ? { controlRoute } : {}),
    agentStartPolicy: projectRequesterAgentStartPolicyV1(getAccountSettings()),
    execute: operation => { daemonOperations.push(operation); return execute(operation, { sessionId, isCurrent: async () => true }); },
  });
  const runtime = createHappierMcpServer(hostClient(sessionId, {
    updateMetadata: () => { localWrites += 1; },
    getActiveTurnAdmissionWitness: () => ({ turnId: 'title-turn', inputId: 'title-input', userMessageSeq: 1, userMessageSeqs: [1],
      agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'yolo',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
    ...clientOverrides,
  }), { credentials: authority === 'account' ? credentials : null, getAccountSettings, isCredentialCurrent: () => true,
    ...(authority === 'session' ? { sessionList: createRestrictedCurrentSessionListActionDependency({ credentials, sessionId,
      serverId: getTestServerBinding().serverId, serverHttpBaseUrl: getTestServerBinding().serverUrl, material: { mode: 'plain' } }) } : {}),
  });
  try {
    await run({ runtime, readSharedMetadata: () => JSON.parse(metadata), persistedWrites: () => writes, localWrites: () => localWrites,
      refuseSessionRead: () => { sessionReadRefused = true; }, daemonOperations: () => daemonOperations, daemon });
  } finally {
    try {
      await runtime.mcp.close();
      await daemon.close();
      await control.close();
    } finally { restore(); await app.close(); }
  }
}

function resetEnvironment() {
  process.env = { ...env };
  resetActiveAccountSettingsSnapshotForTests();
}

function unmockCaseModules() {
  vi.doUnmock('@/session/actions/createCliActionExecutorHarness');
  vi.doUnmock('@/mcp/server/registerHappierMcpBuiltInTools');
  vi.doUnmock('@/discussions/discussionActionDeps');
  vi.doUnmock('@/api/accountServerActionDeps');
  vi.doUnmock('@/api/sessionFollowActionDeps');
}

describe('createHappierMcpServer real host admission', () => {
  // These cases create fresh clients/transports and restore their HTTP adapter.
  // No module mocks change between them. Load the real graph during collection,
  // so compilation cannot outlive a test and overlap its HTTP adapter lifetime.
  beforeEach(resetEnvironment);
  afterEach(unmockCaseModules);
  afterEach(() => vi.restoreAllMocks());

  it.each(['session', 'account'] as const)('reads current UI through the admitted Session caller without a separate permission-depth projection (%s)', async authority => {
    const sessionId = 'actual-happier-session';
    await withCodexNativeAttachFixture(async ({ openConfiguredSession }) => {
      const provider = await openConfiguredSession(undefined, { happier: { command: 'happier-mcp', args: ['serve'] } });
      const lifetime = new AbortController();
      const native = createNativeAgentSessionOperations(provider, sessionId, undefined, undefined, undefined, undefined, undefined, {
        context: { signal: lifetime.signal } as AgentSessionRuntimeContext,
        cwd: '/tmp', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      });
      const unsubscribe = native.subscribeRuntimeEvents(() => {});
      try {
        const { serverId } = getTestServerBinding();
        const attribution = ActionRequestAttributionV1Schema.parse({
          requestRef: 'context-input', requester: { serverId, accountId: 'account-1' }, persona: { serverId, sessionId }, origin: null,
        });
        await native.sendTurnPrompt('Read the current UI context.', { localId: 'context-input', turnId: 'context-turn',
          userMessageSeq: 1, userMessageSeqs: [1], agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
          actionRequestAttributionV1: attribution });
        let witness = native.readActiveTurnAdmissionWitness?.() ?? null;
        expect(witness?.agentStartCaller).toMatchObject({ sessionId, starterDepth: 0, turnDepth: 0 });
        const { createClientActionReverseDispatcher } = await import('@/session/actions/clientActionReverseDispatch');
        const { currentUiContextReadClientRpcMethod, UiActionDispatchRequestV1Schema } = await import('@happier-dev/protocol/actions/clientDispatchV1');
        const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
        const snapshot = CurrentUiContextSnapshotV1Schema.parse({ navigation: { area: 'sessions', screen: 'home' },
          commands: [{ id: 'fold-drafts', title: 'Collapse Drafts' }] });
        let deliveries = 0;
        // The App socket is the external boundary; MCP, caller admission, daemon
        // transport, Session metadata lookup and Action dispatch all stay real.
        const reverse = createClientActionReverseDispatcher(() => ({
          hasConnectedClientRpcHandler: method => method === currentUiContextReadClientRpcMethod(),
          callConnectedClientRpc: async (method, raw, options) => {
            expect(method).toBe(currentUiContextReadClientRpcMethod());
            expect(options.principalAccountId).toBe(attribution.requester?.accountId);
            const request = UiActionDispatchRequestV1Schema.parse(raw);
            expect(request.context.actionCaller).toMatchObject({ kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 });
            deliveries++;
            options.onIssued();
            return { ok: true, result: { v: 1, execution: { ok: true, result: snapshot } } };
          },
        }));
        await withTitleHost(sessionId, () => accountSettingsParse({}), async fixture => withMcpClient(fixture.runtime, async client => {
          const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
            actionId: 'ui.current_context.read', input: {},
          } }));
          expect(reply.isError, JSON.stringify(reply)).not.toBe(true);
          expect(JSON.stringify(reply)).toContain('Collapse Drafts');
          expect(deliveries).toBe(1);
          const spec = CallToolResultSchema.parse(await client.callTool({ name: 'action_spec_get', arguments: { id: 'ui.current_context.read' } }));
          expect(spec.isError, JSON.stringify(spec)).not.toBe(true);
          if (authority === 'account') {
            for (const unavailable of [
              { witness: { ...witness!, agentStartCaller: { kind: 'session' as const, sessionId: 'another-session', starterDepth: 0, turnDepth: 0 } },
                reason: 'turn_witness_projection_invalid' },
              { witness: { ...witness!, agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: -1 } },
                reason: 'turn_witness_projection_invalid' },
              { witness: null, reason: 'turn_witness_absent' },
            ]) {
              witness = unavailable.witness;
              const refused = CallToolResultSchema.parse(await client.callTool({ name: 'action_spec_get', arguments: { id: 'ui.current_context.read' } }));
              expect(refused.isError).toBe(true);
              const content = refused.content.find(item => item.type === 'text');
              if (content?.type !== 'text') throw new Error('Expected an Action failure');
              expect(JSON.parse(content.text)).toMatchObject({ errorCode: 'target_unavailable',
                details: { diagnostic: { reason: unavailable.reason } }, failureCause: { phase: 'mcp.caller_admission' } });
            }
            expect(deliveries).toBe(1);
          }
        }), {
          getActiveTurnAdmissionWitness: () => witness,
          getActiveTurnPermissionWitness: () => null,
          getHostTurnWorkDepth: () => undefined,
        }, authority, reverse);
      } finally { unsubscribe(); lifetime.abort(); await native.resetOrDisposeRuntime(); }
    });
  });

  it('lists Sessions through the daemon when the native host holds neither credentials nor a Session reader', async () => {
    await withTitleHost('c777777777777777777777779', () => accountSettingsParse({}), async fixture => withMcpClient(fixture.runtime, async client => {
      for (const request of [
        { actionId: 'session.list', input: { limit: 10, includeRows: true } },
        { actionId: 'session.targets.resolve', input: { target: { selector: 'self' }, actionId: 'session.status.get' } },
      ]) {
        const result = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: request }));
        expect.soft(JSON.stringify(result)).not.toContain('not_authenticated');
        expect.soft(fixture.daemonOperations().filter(operation => operation.actionId === request.actionId),
          JSON.stringify(result)).toEqual([expect.objectContaining({ input: request.input, surface: 'agent' })]);
      }
    }), {}, 'protected');
  });

  it('executes a Happier Action during an ordinary native Codex turn without Realtime admission', async () => {
    const sessionId = 'actual-happier-session';
    await withCodexNativeAttachFixture(async ({ openConfiguredSession, requests, emitNotification }) => {
      const provider = await openConfiguredSession(undefined, { happier: { command: 'happier-mcp', args: ['serve'] } });
      const lifetime = new AbortController();
      const native = createNativeAgentSessionOperations(provider, sessionId, undefined, undefined, undefined, undefined, undefined, {
        context: { signal: lifetime.signal } as AgentSessionRuntimeContext,
        cwd: '/tmp', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      });
      const unsubscribe = native.subscribeRuntimeEvents(() => {});
      try {
        await native.sendTurnPrompt('Use the Happier Action tool.', { localId: 'ordinary-input', turnId: 'ordinary-turn',
          userMessageSeq: 1, userMessageSeqs: [1],
          agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
        });
        expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1);
        const threadConfig = requests.find(request => request.method === 'thread/start')?.params.config;
        expect(threadConfig).toMatchObject({ 'mcp_servers.happier.enabled': true });
        expect(threadConfig).not.toHaveProperty(['mcp_servers.happier.enabled_tools']);
        expect(native.readActiveTurnAdmissionWitness?.()).toMatchObject({ inputId: 'ordinary-input', turnId: 'ordinary-turn' });
        expect(native.readActiveTurnAdmissionWitness?.()).not.toHaveProperty('nativeRealtimeAdmission');
        await withTitleHost(sessionId, () => accountSettingsParse({}), async fixture => withMcpClient(fixture.runtime, async client => {
          expect((await client.listTools()).tools.map(tool => `mcp__happier__${tool.name}`)).toContain('mcp__happier__action_execute');
          const result = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
            actionId: 'session.title.set', input: { title: 'Ordinary native Codex title' },
          } }));
          expect(result.isError, JSON.stringify(result)).not.toBe(true);
          expect(fixture.readSharedMetadata()).toMatchObject({ summary: { text: 'Ordinary native Codex title' } });
          expect(fixture.persistedWrites()).toBe(1);
          expect(fixture.daemonOperations()).toContainEqual(expect.objectContaining({ actionId: 'session.title.set', witness:
            expect.objectContaining({ inputId: 'ordinary-input', turnId: 'ordinary-turn', userMessageSeq: 1 }) }));
          emitNotification('turn/completed', { threadId: 'fresh-thread', turn: { id: 'provider-turn-1', status: 'completed' } });
          await vi.waitFor(() => expect(native.readActiveTurnAdmissionWitness?.()).toBeNull());
          const ended = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
            actionId: 'session.title.set', input: { title: 'After ordinary completion' },
          } }));
          expect(ended.isError).toBe(true);
          expect(fixture.persistedWrites()).toBe(1);
        }), {
          getActiveTurnAdmissionWitness: () => native.readActiveTurnAdmissionWitness?.() ?? null,
          getActiveTurnPermissionWitness: () => {
            const witness = native.readActiveTurnAdmissionWitness?.();
            return witness ? { turnId: witness.turnId, causalPermissionAuthority: witness.causalPermissionAuthority } : null;
          },
          getHostTurnWorkDepth: turnId => native.readActiveTurnAdmissionWitness?.()?.turnId === turnId ? 0 : undefined,
        }, 'session');
      } finally { unsubscribe(); lifetime.abort(); await native.resetOrDisposeRuntime(); }
    });
  });

  it.runIf(supportsSessionMcpLocalTransport()).each([{ asks: 'owner' }, { asks: 'guest' }] as const)(
    "gives a command in the Agent's shell the rights of the $asks who asked", async ({ asks }) => {
    const sessionId = 'c777777777777777777777781';
    const { serverId, serverUrl } = getTestServerBinding();
    const witness = { turnId: 'asked', inputId: 'asked-input', userMessageSeq: 1, userMessageSeqs: [1], callerPermissionMode: 'yolo' as const,
      agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const },
      actionRequestAttributionV1: { requestRef: 'asked-input', requester: { serverId, accountId: asks === 'owner' ? 'account-1' : 'account-2' },
        persona: { serverId, sessionId }, origin: null } };
    await withTitleHost(sessionId, () => accountSettingsParse({}), async ({ runtime, daemon }) => withTempDir('agent-shell-', async directory => {
      const admitted = await dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority: daemon.authority, admitsTurn: true, createRequest: token => ({
        v: 1, context: { token, sessionId }, operation: { kind: 'turn.admission.authorize', requestId: witness.inputId,
          witness: projectAgentRuntimeDaemonServiceTurnWitnessV1(witness) } }) });
      expect(admitted.ok, JSON.stringify(admitted)).toBe(true);
      await applyTrackedSessionTurnLifecycle({ trackedSessions: [daemon.trackedSession], sessionId, event: 'task_started',
        turnId: witness.turnId, updateSessionMarkerActiveTurn: async () => true });
      const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: () => 'agent-shell' });
      await runtime.mcp.connect(transport);
      const bearerToken = 's'.repeat(43);
      const socketPath = join(directory, 'mcp.sock');
      const server = createServer((request, response) => void transport.handleRequest(request, response));
      await new Promise<void>(resolve => server.listen(socketPath, resolve));
      const contextFile = join(directory, 'context.json');
      await writeFile(contextFile, JSON.stringify({ v: 1, socketPath, bearerToken }), { mode: 0o600 });
      process.env[SESSION_MCP_CONTEXT_FILE_ENV] = contextFile;
      try {
        // The computer's stored sign-in is the owner's, whoever asked.
        const result = await createCliActionExecutorFromCredentials({ serverId, serverApiUrl: serverUrl, credentials: {
          token: `header.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`, encryption: null } })
          .execute('settings.set', { anchor: 'usage.coachPreferences', value: { v: 1, disabledChecks: [], modelSuggestion: 'off' } },
            { surface: 'cli', actionCaller: { kind: 'host' } });
        // The owner's Agent gets as far as the question, which this fixture's Home can't store. The guest's never does.
        expect(JSON.stringify(result)).toContain(asks === 'owner' ? '"phase":"approval.artifact_create"' : 'Ask the Session owner to send this request');
      } finally {
        delete process.env[SESSION_MCP_CONTEXT_FILE_ENV];
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    }), { getActiveTurnAdmissionWitness: () => witness,
      getActiveTurnPermissionWitness: () => ({ turnId: witness.turnId, causalPermissionAuthority: witness.causalPermissionAuthority }),
      getHostTurnWorkDepth: () => 0 }, 'session', undefined, { ownAccountId: 'account-1' });
  });

  it.each((['session', 'account'] as const).flatMap(authority => (['stream', 'terminal'] as const).flatMap(mode => ([
    { starter: 'owner', between: 'owner', rights: 'owner' },
    { starter: 'guest', between: 'owner', rights: 'guest' },
    { starter: 'owner', between: 'guest', rights: 'owner' },
    { starter: 'guest', between: 'owner', rights: 'guest', waits: true },
    ...(mode === 'terminal' ? [{ starter: 'owner', between: 'guest', rights: 'owner', types: true }] as const : []),
  ] as const).map(row => ({ waits: false, types: false, ...row, mode, authority })))))(
    'lets Claude ($mode) answer a background command of the $starter after a message of the $between with the $rights\'s rights ($authority authority, owner\'s message waits: $waits, owner types in the terminal: $types)', async ({ starter, between, rights, waits, types, mode, authority }) => {
    const sessionId = 'c777777777777777777777779';
    const nativeId = '20cfb13d-b6d8-4502-a28a-d54a94962b8c';
    const { serverId } = getTestServerBinding();
    const registryLease = await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: () =>
      resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}), pluginIds: [] }) });
    await registryLease.release();
    const lifetime = new AbortController();
    const claude = createSdkExecFixture({ providerExitOwnership: 'direct', acknowledgePrompts: false });
    const transcripts = createManualTranscriptFollowFixture();
    const plugin = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: claude.service, transcripts: transcripts.service });
    const launch = { ctx: plugin, directory: '/tmp', launchEnv: {}, permissionMode: 'default' as const, happierSessionId: sessionId };
    const operations = mode === 'terminal' ? createClaudeUnifiedTerminalTurnOperations({ ...launch, hostPreference: 'zellij' })
      : createClaudeAgentSdkTurnOperations({ ...launch, publishTranscriptMessages: true });
    const provider = createClaudeNativeSessionRuntimeFromOperations(operations, { kind: 'create', sessionId, cwd: '/tmp' }, { services: { exec: claude.service, logger: plugin.logger }, session: { services: {
      activeInput: { bind: () => ({ dispose() {} }), publishStatus() {} }, models: { bind: () => ({ dispose() {} }) },
    } } } as unknown as AgentSessionRuntimeContext);
    let daemon!: Awaited<ReturnType<typeof createSessionDaemonAuthorityFixture>>;
    const authorizeNewTurn: NonNullable<Parameters<typeof createNativeAgentSessionOperations>[12]> = async (witness, { signal }) => {
      const response = await dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority: daemon.authority, signal, admitsTurn: true, createRequest: token => ({
        v: 1, context: { token, sessionId }, operation: { kind: 'turn.admission.authorize', requestId: witness.inputId,
          witness: projectAgentRuntimeDaemonServiceTurnWitnessV1(witness) } }) });
      if (!response.ok) throw new Error(response.error.code);
      return { status: 'admitted' };
    };
    const native = createNativeAgentSessionOperations(provider, sessionId, undefined, undefined, undefined, undefined, undefined, {
      context: { signal: lifetime.signal } as AgentSessionRuntimeContext,
      cwd: '/tmp', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    }, undefined, [], undefined, undefined, authorizeNewTurn);
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = provider.watch(event => events.push(event));
    // What the Session reports to its daemon about each turn.
    const unsubscribe = native.subscribeRuntimeEvents(event => {
      const report = event.kind === 'turn-start' ? 'task_started' as const : event.kind === 'turn-complete' ? 'assistant_message_end' as const : null;
      if (report && 'turnId' in event) void applyTrackedSessionTurnLifecycle({ trackedSessions: [daemon.trackedSession], sessionId, event: report,
        turnId: event.turnId, updateSessionMarkerActiveTurn: async () => true });
    });
    // The rows Claude Code 2.1.353 writes on stdout.
    const emit = (row: Record<string, unknown>) => claude.emit({ session_id: nativeId, ...row });
    const hasSent = (messages: number) => vi.waitFor(() => expect(claude.written.filter(row => (row as { type?: string }).type === 'user')).toHaveLength(messages), { timeout: 5_000 });
    const says = (content: Record<string, unknown>) => emit({ type: 'assistant', message: { role: 'assistant', content: [content] } });
    const returns = (toolCallId: string, content: string) => emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolCallId, content }] } });
    const ends = (row: Record<string, unknown> = {}) => emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'Done.', queued_turn_count: 0, ...row });
    const stream = {
      async starts() {},
      async receives(messages: number) { await hasSent(messages); },
      async takes(messages: number) {
        await hasSent(messages);
        const sent = claude.written.filter(row => (row as { type?: string }).type === 'user') as { uuid: string }[];
        await emit({ type: 'command_lifecycle', state: 'started', command_uuid: sent[messages - 1]!.uuid });
      },
      async runsInBackground() {
        await emit({ type: 'system', subtype: 'init' });
        await says({ type: 'tool_use', id: 'toolu_background', name: 'Bash', input: { command: 'sleep 20', run_in_background: true } });
        await emit({ type: 'system', subtype: 'task_started', task_id: 'b-command', tool_use_id: 'toolu_background', task_type: 'local_bash' });
        await returns('toolu_background', 'Command running in background with ID: b-command.');
      },
      async answers(text: string, ending = {}) { await says({ type: 'text', text }); await ends(ending); },
      async learnsOfTheEnd() {
        await emit({ type: 'system', subtype: 'task_notification', task_id: 'b-command', tool_use_id: 'toolu_background', status: 'completed', summary: 'Background command completed' });
      },
      async goesOn() {
        await emit({ type: 'system', subtype: 'init' });
        await says({ type: 'tool_use', id: 'toolu_happier', name: 'mcp__happier__action_execute', input: {} });
      },
    };
    // The hooks and rows of Claude Code 2.1.353 in its terminal.
    const hook = (payload: Record<string, unknown>) =>
      vi.mocked(plugin.agentRuntime.sessionHooks.startServer).mock.calls[0]![0].onSessionHook!(nativeId, { session_id: nativeId, ...payload });
    const row = async (value: Record<string, unknown> & { uuid: string }) => {
      const scoped = { sessionId: nativeId, ...value };
      await transcripts.emitRow(scoped);
      await provider.observeSourceTranscript!({ providerSessionId: nativeId, sourceId: value.uuid, row: scoped as never });
    };
    const notice = '<task-notification>\n<task-id>b-command</task-id>\n<tool-use-id>toolu_background</tool-use-id>\n<status>completed</status>\n</task-notification>';
    let answered = 0;
    const terminal: typeof stream = {
      async starts() {
        await operations.startProviderSession({});
        await hook({ hook_event_name: 'SessionStart', source: 'startup', transcript_path: `/tmp/${nativeId}.jsonl` });
      },
      async receives(messages) {
        await vi.waitFor(() => expect(plugin.agentRuntime.terminalHost.injectUserPrompt).toHaveBeenCalledTimes(messages));
      },
      async takes(messages) {
        const prompt = ['starts-command', 'message-between', 'message-waiting'][messages - 1]!;
        await this.receives(messages);
        await hook({ hook_event_name: 'UserPromptSubmit', prompt_id: prompt, prompt });
        // Claude can't tell text the App pastes from text somebody types.
        await row({ type: 'user', uuid: prompt, promptId: prompt, origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', message: { role: 'user', content: prompt } });
      },
      async runsInBackground() {
        await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_background',
          tool_input: { command: 'sleep 20', run_in_background: true }, tool_response: { stdout: '', stderr: '', backgroundTaskId: 'b-command' } });
      },
      async answers(text) {
        await row({ type: 'assistant', uuid: `answer-${++answered}`, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
        await hook({ hook_event_name: 'Stop', last_assistant_message: text });
      },
      async learnsOfTheEnd() {
        await hook({ hook_event_name: 'UserPromptSubmit', prompt_id: 'notified', prompt: notice });
      },
      async goesOn() {
        await row({ type: 'user', uuid: 'notice', promptId: 'notified', origin: { kind: 'task-notification' }, message: { role: 'user', content: notice } });
        await row({ type: 'assistant', uuid: 'reaction', parentUuid: 'notice', message: { role: 'assistant', stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 'toolu_happier', name: 'mcp__happier__action_execute', input: {} }] } });
      },
    };
    const agent = mode === 'terminal' ? terminal : stream;
    const turnRequester = createTurnRequester({ sessionId, ownAccountId: 'account-1', createdHere: true, readLastTypedSender: async () => null, didOthersWrite: async () => false, getServerIdentityId: () => serverId });
    native.setSelfStartedTurnLimit!(turnRequester.limit, turnId => ({ ...turnRequester.typedInTerminal(turnId),
      agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }));
    const ask = (name: string, person: 'owner' | 'guest', seq: number) => {
      const accountId = person === 'owner' ? 'account-1' : 'account-2';
      const actionRequestAttributionV1 = { requestRef: `${name}-input`, requester: { serverId, accountId }, persona: { serverId, sessionId }, origin: null };
      turnRequester.observe({ role: 'user', localId: `${name}-input`, content: { type: 'text', text: name }, meta: {}, actionRequestAttributionV1,
        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: person === 'owner' ? 'owner' : 'sharedEditor' } });
      return native.sendTurnPrompt(name, { localId: `${name}-input`, turnId: name,
        userMessageSeq: seq, userMessageSeqs: [seq], agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' }, actionRequestAttributionV1 });
    };
    try {
      await withTitleHost(sessionId, () => accountSettingsParse({}), async fixture => withMcpClient(fixture.runtime, async client => {
        daemon = fixture.daemon;
        const act = async (actionId: string, input: Record<string, unknown>) =>
          CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: { actionId, input } }));
        const changesAccount = async () => !JSON.stringify(await act('settings.set', { anchor: 'usage.coachPreferences',
          value: { v: 1, disabledChecks: [], modelSuggestion: 'off' } })).includes('Ask the Session owner to send this request');
        await agent.starts();
        const asking = ask('starts-command', starter, 1);
        await agent.takes(1);
        await agent.runsInBackground();
        await agent.answers('It runs in the background.');
        await asking;
        await vi.waitFor(() => expect(events.filter(event => event.kind === 'turn-complete')).toHaveLength(1));
        const asked = ask('message-between', between, 2);
        await agent.takes(2);
        if (types) {
          expect(await changesAccount(), 'the message of the guest').toBe(false);
          const created = await act('tasks.internal.create', { fields: { title: 'A task proposed by the guest' } });
          expect(JSON.stringify(created)).toContain('Ask the Session owner to send this request');
        }
        await agent.answers('An answer to the message.');
        await asked;
        await vi.waitFor(() => expect(events.filter(event => event.kind === 'turn-complete')).toHaveLength(2));
        expect(native.readActiveTurnAdmissionWitness?.()).toBeNull();
        if (types) {
          await hook({ hook_event_name: 'UserPromptSubmit', prompt_id: 'typed', prompt: 'Typed in the terminal' });
          await row({ type: 'user', uuid: 'typed', promptId: 'typed', origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', message: { role: 'user', content: 'Typed in the terminal' } });
          await vi.waitFor(() => expect(native.readActiveTurnAdmissionWitness?.()).not.toBeNull());
          expect(await changesAccount(), 'the text typed in the terminal').toBe(true);
          await agent.answers('An answer to the typed text.');
          await vi.waitFor(() => expect(events.filter(event => event.kind === 'turn-complete')).toHaveLength(3));
        }

        await agent.learnsOfTheEnd();
        const waiting = waits && ask('message-waiting', 'owner', 3);
        if (waits) await agent.receives(3);
        await agent.goesOn();
        await vi.waitFor(() => expect(events.filter(event => event.kind === 'turn-start')).toHaveLength(types ? 4 : 3));
        await vi.waitFor(() => expect(native.readActiveTurnAdmissionWitness?.()).not.toBeNull());
        const answering = native.readActiveTurnAdmissionWitness!()!;
        // Claude works on in the process that ran the command.
        if (mode === 'stream') expect(claude.spawnClient).toHaveBeenCalledTimes(1);
        const titled = await act('session.title.set', { title: 'Set after the command' });
        expect(titled.isError, JSON.stringify(titled)).not.toBe(true);
        // The Session is reachable for both; the owner's Account only for the owner.
        expect(await changesAccount()).toBe(rights === 'owner');

        if (mode === 'stream') await returns('toolu_happier', 'done');
        await agent.answers('The command finished.', { origin: { kind: 'task-notification' } });
        if (waiting) {
          await agent.takes(3);
          await vi.waitFor(() => expect(native.readActiveTurnAdmissionWitness?.()?.turnId).toBe('message-waiting'));
          const own = await act('session.title.set', { title: 'Set for the message that waited' });
          expect(own.isError, JSON.stringify(own)).not.toBe(true);
          expect(await changesAccount(), 'the message that waited').toBe(true);
          await agent.answers('An answer to the message that waited.');
          await waiting;
        }
        await vi.waitFor(() => expect(native.readActiveTurnAdmissionWitness?.()).toBeNull());
        const late = await dispatchCurrentAgentRuntimeDaemonServiceRequest({ authority: daemon.authority, createRequest: token => ({ v: 1,
          context: { token, sessionId }, operation: { kind: 'action.execute', requestId: 'late', actionId: 'session.title.set', input: { title: 'Too late' },
            surface: 'agent', witness: projectAgentRuntimeDaemonServiceTurnWitnessV1(answering) } }) });
        expect(late.ok, JSON.stringify(late)).toBe(false);
        const own = events.find(event => event.kind === 'turn-start' && event.startedBy === 'provider' && event.causedByTurnId !== undefined);
        expect(own).toMatchObject({ causedByTurnId: 'starts-command' });
        expect(events).toContainEqual(expect.objectContaining({ kind: 'transcript-message-committed', text: 'The command finished.',
          turnId: own && 'turnId' in own ? own.turnId : null }));
        expect(events.filter(event => event.kind === 'turn-complete')).toHaveLength(waits || types ? 4 : 3);
      }), {
        getActiveTurnAdmissionWitness: () => native.readActiveTurnAdmissionWitness?.() ?? null,
        getActiveTurnPermissionWitness: () => {
          const witness = native.readActiveTurnAdmissionWitness?.();
          return witness ? { turnId: witness.turnId, causalPermissionAuthority: witness.causalPermissionAuthority } : null;
        },
        getHostTurnWorkDepth: turnId => native.readActiveTurnAdmissionWitness?.()?.turnId === turnId ? 0 : undefined,
      }, authority, undefined, { ownAccountId: 'account-1' });
    } finally { subscription.dispose(); unsubscribe(); lifetime.abort(); await native.resetOrDisposeRuntime(); }
  });

  it.each(['session', 'account'] as const)('uses the exact live native Realtime admission for MCP catalog and Session actions, then withdraws it at End (%s authority)', async authority => {
    const sessionId = 'c777777777777777777777778';
    const registryLease = await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: () =>
      resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}), pluginIds: [] }) });
    await registryLease.release();
    const lifetime = new AbortController();
    const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
    let providerStarts = 0;
    const conversation: AgentSessionRealtimeConversation = {
      inspect: async () => ({ status: 'available', transport: 'webrtc' }),
      start: async () => {
        providerStarts += 1;
        return { status: 'started', transport: { kind: 'webrtc', answerSdp: 'answer' },
          handle: { stop: async () => ({ status: 'stopped' }), watch: () => ({ dispose() {} }), dispose() {} } };
      },
    };
    const provider: AgentSessionRuntime & { realtimeConversation: AgentSessionRealtimeConversation } = {
      realtimeConversation: conversation,
      send: async () => ({ status: 'admitted' }),
      watch: listener => { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; },
      dispose: async () => {},
    };
    const native = createNativeAgentSessionOperations(provider, sessionId, undefined, undefined, undefined, undefined, undefined, {
      // External Agent context: these declared facets consume only the runtime lifetime.
      context: { signal: lifetime.signal } as AgentSessionRuntimeContext,
      cwd: '/tmp', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
    const unsubscribe = native.subscribeRuntimeEvents(() => {});
    const handlers = new Map<string, RpcHandler>();
    const admissions: NativeRealtimeInputAdmissionV1[] = [];
    const registration = registerAgentSessionRealtimeVoiceRpc({
      rpc: { registerHandler: (method, handler) => { handlers.set(method, handler); } }, runtime: native,
      getHappierSessionId: () => sessionId, ownerId: 'session-occurrence', agentGeneration: 'native-generation',
      isOccurrenceCurrent: () => true, resolveProviderOccurrenceId: () => 'live-provider-occurrence',
      resolveRetirementSignal: () => null, resolveConversation: () => ({ conversation, retirementSignal: null }),
      // The canonical host hook remains real. Daemon native-fact admission is
      // separately covered by its control-service composition tests.
      admitNativeInput: async ({ admission, conversation: admittedConversation, signal }) => {
        admissions.push(admission);
        const admitted = native.admitAgentSessionRealtimeInput?.({ admission, conversation: admittedConversation, signal,
          agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } });
        if (!admitted) throw new Error('Native input admission unavailable');
        return { dispose: async () => { admitted.dispose(); } };
      },
    });
    const providerRef = { pluginId: 'acme.agent-plugin', localId: 'realtime' };
    const applicationAttemptId = 'person-start-attempt';
    const startRequest = { v: 1, provider: providerRef, applicationAttemptId, transport: { kind: 'webrtc', offerSdp: 'offer' } };
    const ownerContext = { signal: lifetime.signal, callerAuthority: 'present_user',
      authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } } satisfies RpcHandlerContext;
    const invokeRealtime = async (method: string, request: unknown, context: RpcHandlerContext) => {
      const handler = handlers.get(method);
      if (!handler) throw new Error(`Missing real Realtime RPC handler: ${method}`);
      return await handler(request, context);
    };
    let sequence = 0;
    const startTurn = (turnId: string) => {
      for (const listener of listeners) listener({ kind: 'turn-start', sequence: ++sequence, sessionId, emittedAtMs: sequence,
        turnId, startedBy: 'provider' });
    };
    const completeTurn = (turnId: string) => {
      for (const listener of listeners) listener({ kind: 'turn-complete', sequence: ++sequence, sessionId, emittedAtMs: sequence, turnId });
    };
    let witnessOverride: ReturnType<NonNullable<typeof native.readActiveTurnAdmissionWitness>> | undefined;
    try {
      for (const context of [
        { signal: ownerContext.signal, callerAuthority: 'present_user', authorization: { kind: 'session.write', sessionId } },
        { signal: ownerContext.signal, callerAuthority: 'present_user' },
      ] satisfies readonly RpcHandlerContext[]) {
        expect(await invokeRealtime(SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_START, startRequest, context))
          .toMatchObject({ ok: false, code: 'agent_realtime_owner_required' });
        expect(providerStarts).toBe(0);
        expect(admissions).toHaveLength(0);
        const unadmittedTurnId = `unadmitted-provider-turn-${sequence + 1}`;
        startTurn(unadmittedTurnId);
        expect(native.readActiveTurnAdmissionWitness?.()).toBeNull();
        completeTurn(unadmittedTurnId);
      }
      expect(await invokeRealtime(SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_START, startRequest, ownerContext))
        .toMatchObject({ status: 'started' });
      expect(providerStarts).toBe(1);
      expect(admissions).toHaveLength(1);
      const admission = admissions[0];
      if (!admission) throw new Error('Owner Start did not admit a native input');
      startTurn('native-speech-turn');
      expect(native.readActiveTurnAdmissionWitness?.()).toMatchObject({ inputId: admission.admissionId,
        turnId: 'native-speech-turn', nativeRealtimeAdmission: admission, userMessageSeq: null, userMessageSeqs: [] });
      await withTitleHost(sessionId, () => accountSettingsParse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: {
        'session.permission.respond': ['agent'], 'approval.request.decide': ['agent'],
      } } }), async fixture => withMcpClient(fixture.runtime, async client => {
        for (const request of [
          { name: 'action_execute', arguments: { actionId: 'session.list', input: {} } },
          { name: 'action_spec_search', arguments: { query: 'session.title.set' } },
          { name: 'action_spec_get', arguments: { id: 'session.title.set' } },
          { name: 'action_execute', arguments: { actionId: 'session.title.set', input: { title: 'Native voice title' } } },
        ]) {
          const result = CallToolResultSchema.parse(await client.callTool(request));
          expect(result.isError, JSON.stringify({ request, result })).not.toBe(true);
        }
        expect(fixture.readSharedMetadata()).toMatchObject({ summary: { text: 'Native voice title' } });
        expect(fixture.persistedWrites()).toBe(1);
        const daemonLists = fixture.daemonOperations().filter(operation => operation.actionId === 'session.list');
        expect(daemonLists).toHaveLength(authority === 'account' ? 1 : 0);
        if (authority === 'account') expect(daemonLists[0]).toMatchObject({ surface: 'agent', witness: {
          turnId: 'native-speech-turn', inputId: admission.admissionId, nativeRealtimeAdmission: admission,
          userMessageSeq: null, userMessageSeqs: [],
        } });
        for (const request of [
          { actionId: 'session.permission.respond', input: { sessionId, requestId: 'native-permission', decision: 'allow' } },
          { actionId: 'approval.request.decide', input: { artifactId: 'native-approval', decision: 'approve' } },
        ]) {
          const denied = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: request }));
          expect(denied.isError).toBe(true);
          expect(JSON.stringify(denied)).toContain('present_user_required');
        }
        const witness = native.readActiveTurnAdmissionWitness?.();
        if (!witness) throw new Error('Expected live native witness');
        for (const invalid of [
          { ...witness, inputId: 'unrelated-input' },
          { ...witness, agentStartCaller: { kind: 'session' as const, sessionId: 'foreign-session', starterDepth: 0, turnDepth: 0 } },
          { ...witness, signal: undefined },
        ]) {
          witnessOverride = invalid;
          for (const request of [
            { name: 'action_spec_get', arguments: { id: 'session.title.set' } },
            { name: 'change_title', arguments: { title: 'Refused native title' } },
          ]) {
            const refused = CallToolResultSchema.parse(await client.callTool(request));
            expect(refused.isError).toBe(true);
            expect(JSON.stringify(refused)).toContain('target_unavailable');
          }
        }
        witnessOverride = undefined;
        expect(await invokeRealtime(SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_STOP,
          { v: 1, provider: providerRef, applicationAttemptId }, ownerContext)).toMatchObject({ status: 'stopped' });
        expect(lifetime.signal.aborted).toBe(false);
        expect(witness.signal?.aborted).toBe(true);
        expect(native.readActiveTurnAdmissionWitness?.()).toBeNull();
        const ended = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
          actionId: 'session.title.set', input: { title: 'After End' },
        } }));
        expect(ended.isError).toBe(true);
        expect(JSON.stringify(ended)).toContain('target_unavailable');
        expect(fixture.persistedWrites()).toBe(1);
      }), {
        getActiveTurnAdmissionWitness: () => {
          const witness = witnessOverride ?? native.readActiveTurnAdmissionWitness?.();
          // The host samples Session permission policy beside the native input facts.
          return witness ? { ...witness, callerPermissionMode: 'default' } : null;
        },
        getActiveTurnPermissionWitness: () => null, getHostTurnWorkDepth: () => undefined,
      }, authority);
    } finally { registration.dispose(); lifetime.abort(); unsubscribe(); await native.resetOrDisposeRuntime(); }
  });

  it.each(['ready', 'missing_identity'] as const)('prepares an explicit addressed reply through the daemon async Home snapshot and original custody (%s)', async snapshotKind => {
    const sessionId = 'c777777777777777777777777';
    const serverIdentityId = 'srv_explicit_reply_home';
    const binding = { serverId: `reply-profile-${snapshotKind}`, serverUrl: `https://explicit-reply-${snapshotKind.replace('_', '-')}.test` };
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const addressing = { discussionId: 'discussion', messageId: 'question', throughSeq: 14, participantSessionId: sessionId };
    const witness = { turnId: 'native-turn', inputId: 'original-input', userMessageSeq: 3, userMessageSeqs: [3],
      agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 }, discussionAddressing: addressing };
    const features = FeaturesResponseSchema.parse({ features: {
      sessions: { enabled: true, conversations: { enabled: true } }, sharing: { enabled: true, session: { enabled: true } },
    }, capabilities: snapshotKind === 'ready' ? { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId } } : {} });
    const app = fastify();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: binding.serverUrl });
    app.get('/v1/features', async () => features);
    app.get('/v2/sessions/:sessionId', async () => ({ session: createCurrentSessionProjectionRecordFixture({ id: sessionId, share: null,
      encryptionMode: 'plain', metadata: JSON.stringify(createTestMetadata()),
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    }) }));
    app.get('/v1/discussions/discussion/participants', async () => ({ discussionId: 'discussion', ownerAccountId: 'owner', access: 'owner', grants: [],
      participants: [{ participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed', createdAt: 1 }] }));
    app.get(`/v2/sessions/${sessionId}/messages/by-local-id/original-input/reply`, async () => SessionMessageReplyReadResultV1Schema.parse({
      v: 1, status: 'available', progress: { v: 1, mode: 'return', disposition: 'return_pending', acceptedTurnId: witness.turnId, discussion: addressing },
    }));
    app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
    app.get('/v1/artifacts', async request => artifactListResponse(`http://localhost${request.url}`, []));
    app.get('/v1/artifacts/:artifactId', async (_request, reply) => reply.code(404).send({ error: 'Artifact not found' }));
    const captured: ReturnType<typeof ApprovalRequestV2Schema.parse>[] = [];
    app.post('/v1/artifacts', async request => {
      const body = z.object({ id: z.string(), header: z.string(), body: z.string(), dataEncryptionKey: z.string() }).parse(request.body);
      const content = z.object({ body: z.string() }).parse(decodePlainArtifactStoredContent(body.body));
      captured.push(ApprovalRequestV2Schema.parse(JSON.parse(content.body)));
      return { ...body, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    });
    const originalFetch = globalThis.fetch;
    // Home HTTP is the boundary. Daemon capability TCP and all MCP/Action,
    // feature-store, original-custody and approval-codec logic remain real.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (new URL(String(url)).origin !== binding.serverUrl) return originalFetch(url, init);
      const response = await app.inject({ method: 'GET', url: new URL(String(url)).pathname });
      return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
    });
    const store = createServerUrlServerFeaturesSnapshotStore({ serverUrl: binding.serverUrl, token });
    const settings = createActionSettingsProvider({ accountSettings: accountSettingsParse({}) });
    let publications = 0;
    const execute = createDaemonSessionAccountActionExecutor({ serverId: binding.serverId, serverHttpBaseUrl: binding.serverUrl,
      token, credentials, machineId: 'machine-1', resolveServerFeaturesSnapshot: () => store.refresh(),
      createExecutor: (_depth, _current, postAgentDiscussionMessage) => createCliActionExecutor({ token, credentials,
        sessionId, mode: 'plain', ctx: null, serverId: binding.serverId, serverIdentityId, serverHttpBaseUrl: binding.serverUrl,
        resolveServerFeaturesSnapshot: () => store.refresh(), actionsSettingsProvider: settings, postAgentDiscussionMessage,
        pluginActionExecutionOwner: 'current_process' }),
      postAgentDiscussionMessage: async () => { publications += 1; return { v: 1, ok: false, error: 'discussion_post_denied' }; },
    });
    // Like the daemon, run the Action against the Session's own Home.
    const daemon = await createSessionDaemonAuthorityFixture({ sessionId, execute: operation => runWithServerHttpBaseUrl(binding.serverUrl,
      () => execute(operation, { sessionId, isCurrent: async () => true })) });
    await store.refresh();
    const runtime = createHappierMcpServer(hostClient(sessionId, { getServerBinding: () => binding, getActiveTurnAdmissionWitness: () => witness,
      getServerFeaturesSnapshot: () => store.getSnapshot() }), { credentials: null, sessionCredentials: credentials,
      requiredDirectActionIds: ['discussion.reply'], actionsSettingsProvider: settings });
    try {
      expect(await store.refresh()).toMatchObject({ status: 'ready', features });
      expect(runtime.toolNames).toContain('discussion_reply');
      await withMcpClient(runtime, async client => {
        const result = await client.callTool({ name: 'discussion_reply', arguments: { discussionId: addressing.discussionId,
          replyTarget: { kind: 'message', messageId: addressing.messageId },
          content: { v: 1, parts: [{ t: 'text', text: 'The explicit requested answer' }] } } });
        if (snapshotKind === 'missing_identity') expect(result).toMatchObject({ isError: true,
          content: expect.arrayContaining([expect.objectContaining({ type: 'text', text: expect.stringContaining('discussion_content_unavailable') })]) });
        else expect(result.isError ?? false, JSON.stringify(result)).toBe(false);
      });
      if (snapshotKind === 'missing_identity') {
        expect(captured).toHaveLength(0);
        expect(publications).toBe(0);
        return;
      }
      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({ actionId: 'discussion.reply', actionArgs: {
        localId: deriveSessionMessageReplyReturnLocalIdV1({ sessionId, localId: witness.inputId, acceptedTurnId: witness.turnId }),
        replyTarget: { kind: 'message', messageId: addressing.messageId },
        content: { v: 1, parts: [{ t: 'text', text: 'The explicit requested answer' }] },
      }, executionOriginV1: { serverId: binding.serverId, serverIdentityId,
        sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: witness.turnId, sourceInputId: witness.inputId, discussionAddressing: addressing },
        discussionReplyReturn: { serverId: serverIdentityId, requestLocalId: witness.inputId, acceptedTurnId: witness.turnId } } });
      expect(publications).toBe(0);
    } finally {
      await runtime.mcp.close();
      await daemon.close();
      restoreHttp();
      await app.close();
    }
  });

  it('retains content-free discovery and execution repair details over native MCP', async () => {
    const sessionId = 'c666666666666666666666667';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata() });
    process.env.HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT = '1';
    vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({ kind: 'available', plugins: [], tools: [] });
    const sessionAuthority = await createSessionDaemonAuthorityFixture({ sessionId, agentStartPolicy: accountSettingsParse({}),
      execute: operation => daemon.executor.execute(ActionIdSchema.parse(operation.actionId), operation.input, {
        surface: operation.surface, authority: 'account_automation', actionCaller: { kind: 'host' }, defaultSessionId: sessionId,
      }) });
    const bridge = await createHappierMcpBridge(hostClient(sessionId, {
      getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: { bots: { enabled: true } }, capabilities: {} }) }),
      getActiveTurnAdmissionWitness: () => ({ turnId: 'catalog-turn', inputId: 'catalog-input', userMessageSeq: 1, userMessageSeqs: [1],
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
    }), { sessionCredentials: { token: 'catalog-test-token', encryption: null } });
    const client = new Client({ name: 'native-discovery-contract-test', version: '1' });
    try {
      const config = bridge.mcpServers.happier;
      await client.connect(new StdioClientTransport({ command: config.command,
        args: [...(config.args ?? [])], env: config.env ? { ...config.env } : undefined }));
      const cases = [
        { name: 'action_spec_get', arguments: { id: 'definitely.invalid.action' }, path: ['id'], code: 'unknown_action' },
        { name: 'action_spec_get', arguments: { id: 'acme.external/actions/private-unknown-action' }, path: ['id'], code: 'unknown_action' },
        { name: 'action_spec_get', arguments: { id: 'session.spawn_new', schemaPath: '/inputSchema/definitions/not-a-section' },
          path: ['schemaPath'], code: 'invalid_schema_path' },
        { ...resolveOptions({ actionId: 'definitely.invalid.action', fieldPath: 'bogus' }), path: ['actionId'], code: 'unknown_action' },
        { ...resolveOptions({ actionId: 'session.spawn_new', fieldPath: 'bogus' }), path: ['fieldPath'], code: 'unknown_field' },
        { ...resolveOptions({ actionId: 'session.spawn_new', fieldPath: 'configuration', draftInput: {} }),
          path: ['draftInput', 'agentTarget'], code: 'invalid_selection' },
        { name: 'action_execute', arguments: { actionId: 'agents.config_options.list', input: {
          backendTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-6-luna', machineId: 'machine', serverId: 'private-home-value', limit: 50,
        } }, path: ['serverId'], code: 'invalid_type' },
        { name: 'action_execute', arguments: { actionId: 'agents.config_options.list', input: {
          backendTargetKey: 'agent:happier.agent.codex/codex', modelId: 123,
        } }, path: ['modelId'], code: 'invalid_type' },
      ];
      for (const testCase of cases) {
        const reply = CallToolResultSchema.parse(await client.callTool({ name: testCase.name, arguments: testCase.arguments }));
        expect(reply.isError).toBe(true);
        const content = reply.content.find(item => item.type === 'text');
        if (content?.type !== 'text') throw new Error('Missing refusal payload');
        const payload = JSON.parse(content.text);
        expect(payload, testCase.name).toMatchObject({ errorCode: 'invalid_parameters',
          details: { issues: expect.arrayContaining([expect.objectContaining({ code: testCase.code, path: testCase.path })]) } });
        expect(content.text).not.toContain('private-home-value');
        expect(content.text).not.toContain('private-unknown-action');
      }
      const discovered = CallToolResultSchema.parse(await client.callTool({ name: 'action_spec_get',
        arguments: { id: 'session.bot.face.set' } }));
      expect(discovered.isError, JSON.stringify(discovered)).not.toBe(true);
      const discoveryText = discovered.content.find(item => item.type === 'text');
      if (discoveryText?.type !== 'text') throw new Error('Missing face authoring discovery');
      const definition = PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(JSON.parse(discoveryText.text)).actionSpec;
      expect(definition?.description).toContain('8%');
      expect(definition?.description).toContain('quiet and needsYou');
      expect(definition?.description).toContain('details.issues[].constraint');
      const faceHint = definition?.inputHints?.fields.find(field => field.path === 'face')?.description;
      expect(faceHint).toContain('8%');
      expect(faceHint).toContain('quiet and needsYou');
      expect(faceHint).toContain('details.issues[].constraint');
      const outline = 'M40 40 L42 40 L42 42 L40 42 Z';
      const rejected = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
        actionId: 'session.bot.face.set', input: { sessionId,
          face: { shape: { v: 1, origin: 'custom', fill: [outline], mouth: [41, 75, 0.8] } } },
      } }));
      expect(rejected.isError).toBe(true);
      const rejectionText = rejected.content.find(item => item.type === 'text');
      if (rejectionText?.type !== 'text') throw new Error('Missing face authoring repair details');
      expect(JSON.parse(rejectionText.text)).toMatchObject({ errorCode: 'invalid_parameters', details: {
        issues: expect.arrayContaining([
          expect.objectContaining({ code: 'custom', path: ['face', 'shape'],
            constraint: { rule: 'body_coverage', minimumRatio: 0.08 } }),
          expect.objectContaining({ code: 'custom', path: ['face', 'shape'],
            constraint: { rule: 'mouth_containment', mood: 'quiet', maximumSignedDistance: 0 } }),
          expect.objectContaining({ code: 'custom', path: ['face', 'shape'],
            constraint: { rule: 'mouth_containment', mood: 'needsYou', maximumSignedDistance: 0 } }),
        ]),
      } });
      expect(rejectionText.text).not.toContain(outline);
    } finally { await client.close(); bridge.happierMcpServer.stop(); await sessionAuthority.close(); await daemon.close(); }
  }, 30_000);

  it('retains canonical Run start issues and certainty for all three cont24 native payloads', async () => {
    const sessionId = 'c666666666666666666666670';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata() });
    process.env.HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT = '1';
    vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({ kind: 'available', plugins: [], tools: [] });
    const sessionAuthority = await createSessionDaemonAuthorityFixture({ sessionId, agentStartPolicy: accountSettingsParse({}),
      execute: operation => daemon.executor.execute(ActionIdSchema.parse(operation.actionId), operation.input, {
        surface: operation.surface, authority: 'account_automation', actionCaller: { kind: 'host' }, defaultSessionId: sessionId,
      }) });
    const bridge = await createHappierMcpBridge(hostClient(sessionId, {
      getActiveTurnAdmissionWitness: () => ({ turnId: 'catalog-turn', inputId: 'catalog-input', userMessageSeq: 1, userMessageSeqs: [1],
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
    }));
    const client = new Client({ name: 'native-run-start-repair-test', version: '1' });
    const base = { intent: 'agent', backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      instructions: 'Reply with exactly: Run ORC_C2_CONT24_OK. Do not use tools, files, shell, or delegate.',
      display: { title: 'C2-cont24 F1 Execution Run 20261022' }, permissionMode: 'read_only', retentionPolicy: 'persistent',
      runClass: 'bounded', ioMode: 'request_response', cwd: '/tmp', configOptions: { reasoning_effort: 'low' },
      waitForCompletion: true, waitTimeoutSeconds: 45 };
    const selections = [
      { modelId: 'gpt-6-luna', connectedServices: ['happier.agent.codex/openai-codex:profile:705530f2-81e8-4ba2-bc7b-7929a4b95b5a'] },
      { modelId: 'gpt-6-luna', connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: '705530f2-81e8-4ba2-bc7b-7929a4b95b5a' },
      } } },
      { modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-6-luna' } },
    ];
    try {
      const config = bridge.mcpServers.happier;
      await client.connect(new StdioClientTransport({ command: config.command,
        args: [...(config.args ?? [])], env: config.env ? { ...config.env } : undefined }));
      for (const selection of selections) {
        const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute',
          arguments: { actionId: 'execution.run.start', input: { ...base, ...selection } } }));
        expect(reply.isError).toBe(true);
        const content = reply.content.find(item => item.type === 'text');
        if (content?.type !== 'text') throw new Error('Missing Run refusal');
        expect(JSON.parse(content.text)).toMatchObject({ errorCode: 'invalid_parameters', details: {
          executionRunStart: { v: 1, runCreation: 'noRunCreated' },
          issues: [{ code: 'invalid_value', path: ['retentionPolicy'], acceptedValues: ['ephemeral', 'resumable'] }],
        } });
        expect(content.text).not.toContain(base.instructions);
        expect(content.text).not.toContain('705530f2');
        // Changing only the refused field admits each discovered selection
        // through the real input contract, without starting a native process.
        expect(getActionSpec('execution.run.start').inputSchema.safeParse({
          ...base, ...selection, retentionPolicy: 'resumable',
        }).success).toBe(true);
      }
    } finally { await client.close(); bridge.happierMcpServer.stop(); await sessionAuthority.close(); await daemon.close(); }
  }, 30_000);

  it.each(['account', 'session'] as const)('reaches committed Review preflight from its native Session caller (%s custody)', async authorityScope => {
    await withTempDir('f1-review-', async cwd => {
      const git = (...args: string[]) => runScmExecutable(cwd, 'git', args);
      git('init');
      git('-c', 'user.name=Review fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-m', 'base');
      const baseCommit = git('rev-parse', 'HEAD');
      await writeFile(join(cwd, 'total.txt'), '2 + 2 = 5\n');
      git('add', 'total.txt');
      git('-c', 'user.name=Review fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'comparison');
      const headRef = git('rev-parse', 'HEAD');
      const sessionId = 'c666666666666666666666672';
      const machineId = 'machine-1';
      const accountSettings = accountSettingsParse({});
      const metadata = createTestMetadata({ machineId, path: cwd });
      const catalogs = await installAccountCatalogDaemonTransport({ sessionId, serveAccountCatalog: true,
        readMetadata: () => metadata });
      const { credentials } = catalogs;
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettings, rawSettings: {},
        settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
        scopeKey: runWithServerHttpBaseUrl(getTestServerBinding().serverUrl, () => resolveAccountSettingsScopeKey(credentials)),
        promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] },
      });
      vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({ kind: 'available', plugins: [], tools: [] });
      const backendTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;
      const modelSelection = { agentTargetKey: 'agent:happier.agent.opencode/opencode',
        providerConnectionId: 'pc_772b2066-8bb9-4832-8082-ea867eff0672', modelId: 'deepseek-flash' };
      const readRoleSources = createRoleSourceReader({});
      const sessionRoles = createSessionRoleContext({ readMetadata: () => metadata,
        readOrganization: async () => ({}), readRoleSources,
        readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }),
        readAppliedChildSelection: () => ({ status: 'applied', backendTarget, modelId: modelSelection.modelId,
          modelSelection, connectedServices: null }),
      });
      const host = hostClient(sessionId, { runtimeActionMachineId: machineId, getBackendTarget: () => backendTarget,
        getMetadataSnapshot: () => metadata, getCurrentSessionLocation: () => ({ machineId, path: cwd }),
        getSessionRoleContext: () => sessionRoles, readRoleSources,
        getActiveTurnAdmissionWitness: () => ({ turnId: 'catalog-turn', inputId: 'catalog-input', userMessageSeq: 1, userMessageSeqs: [1],
          agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default',
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } }),
      });
      let manager: ExecutionRunHostBridge | undefined;
      const registration = registerExecutionRunHandlers(host.rpcHandlerManager, { sessionId, cwd, parentProvider: 'opencode',
        sendAcp: async () => {}, onManagerCreated: created => { manager = created; } });
      const daemonExecute = createProductionSessionDaemonExecutor(credentials);
      const daemonActionIds: string[] = [];
      const authority = await createSessionDaemonAuthorityFixture({ sessionId, agentStartPolicy: accountSettings,
        execute: operation => {
          daemonActionIds.push(operation.actionId);
          return daemonExecute(operation, { sessionId, isCurrent: async () => true });
        } });
      process.env.HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT = '1';
      const bridge = await createHappierMcpBridge(host, { authorityScope, sessionCredentials: credentials,
        ...(authorityScope === 'account' ? { credentials, accountSettings } : {
          actionsSettingsProvider: createScopedRuntimeActionSettingsProvider(normalizeActionsSettingsV1({})),
        }),
      });
      const client = new Client({ name: 'native-review-admission-test', version: '1' });
      try {
        const config = bridge.mcpServers.happier;
        await client.connect(new StdioClientTransport({ command: config.command,
          args: [...(config.args ?? [])], env: config.env ? { ...config.env } : undefined }));
        const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
          actionId: 'review.start', input: { cwd, scope: 'changes', changeType: 'committed',
            base: { kind: 'commit', baseCommit }, headRef, instructions: 'Review the committed comparison without editing files.',
            reviewers: [{ kind: 'engine', engineId: 'opencode', childSelection: 'agentDefault', modelSelection }],
          },
        } }));
        const content = reply.content.find(item => item.type === 'text');
        if (content?.type !== 'text') throw new Error('Missing native review result');
        const result: unknown = JSON.parse(content.text);
        // Account custody reaches Project lookup. Restricted custody has no
        // Account to look a Project up with and stops at that typed refusal.
        expect(result, JSON.stringify(result)).toMatchObject({
          errorCode: authorityScope === 'account' ? 'project_association_unavailable' : 'not_authenticated',
        });
        // Only the daemon knows this Machine's installed engines. The Review start itself never leaves the Session host.
        expect(daemonActionIds).toEqual(['review.engines.list']);
        expect(manager?.listPublicForRequest({}, sessionId, undefined, undefined, undefined)?.runs).toEqual([]);
      } finally {
        await client.close(); await bridge.happierMcpServer.stop(); await authority.close();
        registration.dispose(); await manager?.dispose(); await catalogs.close();
      }
    });
  }, 30_000);

  it('starts a helper from a Run of a Full guest Session with that guest account policy', async () => {
    const sessionId = 'c666666666666666666666677';
    const leader = { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' } as const;
    const helper = { kind: 'backend', backendId: 'pi', sourceKind: 'built_in' } as const;
    const accountSettings = accountSettingsParse({});
    const roles = createSessionRoleContext({ readMetadata: () => createTestMetadata(),
      readOrganization: async () => ({}), readRoleSources: createRoleSourceReader({}),
      readAppliedChildSelection: () => ({ status: 'applied' as const, backendTarget: helper,
        modelId: 'fixture-helper-model', connectedServices: null }),
    });
    const host = hostClient(sessionId, { runtimeActionMachineId: 'machine-1', getBackendTarget: () => leader,
      getMetadataSnapshot: () => createTestMetadata({ machineId: 'machine-1', path: configuration.happyHomeDir }),
      getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: configuration.happyHomeDir }),
      getSessionRoleContext: () => roles,
      getAgentStartRunCaller: () => ({ hostSessionId: sessionId, callingRunId: 'full-guest-run', callingRunDepth: 0,
        readAppliedChildSelection: () => ({ status: 'applied' as const, backendTarget: helper,
          modelId: 'fixture-helper-model', connectedServices: null }),
      }),
      getServerFeaturesSnapshot: () => ({ status: 'ready' as const, features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) }),
      getActiveTurnAdmissionWitness: () => ({ turnId: 'full-guest-turn', inputId: 'full-guest-input', userMessageSeq: 1, userMessageSeqs: [1],
        agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'yolo',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
    });
    const runStart = vi.fn(async (_input: unknown, _context: unknown) => ({
      runId: 'full-guest-helper-run', callId: 'full-guest-helper-call', sidechainId: 'full-guest-helper-sidechain',
    }));
    host.rpcHandlerManager.registerHandler('execution.run.start', runStart);
    const home = fastify();
    home.get(`/v2/sessions/${sessionId}`, async request => {
      expect(request.headers.authorization).toBe('Bearer guest-account-token');
      return { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'e2ee', botPausedAt: null }) };
    });
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: getTestServerBinding().serverUrl });
    const runtime = createHappierMcpServer(host, { authorityScope: 'account',
      credentials: { token: 'guest-account-token', encryption: null }, accountSettings,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings }),
    });
    try {
      const reply = await runtime.executeTool({ toolName: 'action_execute', toolCallId: 'full-guest-helper-start', args: {
        actionId: 'execution.run.start', input: { intent: 'delegate', backendTarget: helper,
          instructions: 'Inspect the result', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
          ioMode: 'request_response', waitForCompletion: false },
      } });
      expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, result: { runId: 'full-guest-helper-run' } });
      expect(runStart).toHaveBeenCalledOnce();
      expect(runStart.mock.calls[0]?.[0]).toMatchObject({ permissionMode: 'read_only' });
      expect(runStart.mock.calls[0]?.[1]).not.toHaveProperty('localActionContext.admittedRestrictedSessionRunStart');
    } finally {
      restoreHttp();
      await runtime.mcp.close();
      await home.close();
    }
  });

  it.each([
    { label: 'the Restricted Session', runCaller: undefined, guestProof: true, expected: true, paused: false },
    { label: 'that Session while its Bot is paused', runCaller: undefined, guestProof: true, expected: false, paused: true },
    { label: 'a Run of that Restricted Session', runCaller: { hostSessionId: 'c666666666666666666666676', callingRunId: 'fixture-calling-run', callingRunDepth: 0 }, guestProof: true, expected: true, paused: false },
    { label: 'another person’s Run', runCaller: { hostSessionId: 'other-session', callingRunId: 'foreign-run', callingRunDepth: 0 }, guestProof: true, expected: false, paused: false },
    { label: 'a Run without a Session', runCaller: { runId: 'orphan-run', runDepth: 0 }, guestProof: true, expected: false, paused: false },
    { label: 'a Run without guest proof', runCaller: { hostSessionId: 'c666666666666666666666676', callingRunId: 'unproved-run', callingRunDepth: 0 }, guestProof: false, expected: false, paused: false },
  ])('handles a read-only helper from $label that received the choice', async ({ runCaller, guestProof, expected, paused }) => {
    const sessionId = 'c666666666666666666666676';
    const leader = { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' } as const;
    const helper = { kind: 'backend', backendId: 'pi', sourceKind: 'built_in' } as const;
    const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
    const targetKey = buildBackendTargetKeyV2(helper);
    const ordinarySettings = accountSettingsParse({});
    const policy = guestProof ? { sessionHelperAdmissionV1: { accountId: 'guest-account', sessionId,
      evaluated: { workDepth: 1, agentTargetKeys: [targetKey] } } } : {
      workDepthLimit: ordinarySettings.workDepthLimit,
      sessionAgentStartAllowListsV1: ordinarySettings.sessionAgentStartAllowListsV1,
      sessionAgentSpawnPolicyV1: ordinarySettings.sessionAgentSpawnPolicyV1,
    };
    const daemon = await createSessionDaemonAuthorityFixture({ sessionId,
      dispatchService: async request => {
        expect(request.operation.kind).toBe('agent_start.policy.read');
        return { ok: true, result: { kind: 'agent_start.policy', policy } };
      },
      execute: async operation => { throw new Error(`Unexpected daemon Action: ${operation.actionId}`); },
    });
    const features = () => ({ status: 'ready' as const, features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) });
    const roles = createSessionRoleContext({ readMetadata: () => createTestMetadata(),
      readOrganization: async () => ({}), readRoleSources: createRoleSourceReader({}),
      readAppliedChildSelection: () => ({ status: 'applied', backendTarget: leader,
        modelId: 'fixture-lead-model', connectedServices: null }),
    });
    // The live client of a Session names no computer for its Actions, so the start may not depend on reading one.
    const host = hostClient(sessionId, {
      hasOwnerMetadataAuthority: () => false, getBackendTarget: () => leader,
      getMetadataSnapshot: () => createTestMetadata({ machineId: 'machine-1', path: configuration.happyHomeDir }),
      getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: configuration.happyHomeDir }),
      getSessionRoleContext: () => roles,
      // The Session's own scoped read, as its live client makes it.
      ...(guestProof ? { readRestrictedSessionDetail: (signal?: AbortSignal) => fetchSessionById({ token: 'guest-session-token',
        sessionId, sessionDetailProof: { 'x-session-detail-proof': 'signed-for-this-session' }, reason: 'session-action', signal }) } : {}),
      ...(runCaller ? { getAgentStartRunCaller: () => ({ ...runCaller,
        readAppliedChildSelection: () => ({ status: 'applied' as const, backendTarget: helper,
          modelId: 'fixture-helper-model', connectedServices: null }),
      }) } : {}),
      getServerFeaturesSnapshot: features,
      getActiveTurnAdmissionWitness: () => ({ turnId: 'catalog-turn', inputId: 'catalog-input', userMessageSeq: 1, userMessageSeqs: [1],
        agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'yolo',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
    });
    const home = fastify();
    // The installed token alone reads no other person's Session.
    home.get(`/v2/sessions/${sessionId}`, async (request, reply) => request.headers['x-session-detail-proof'] === 'signed-for-this-session'
      ? { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'e2ee', dataEncryptionKey: null,
          botPausedAt: paused ? 1 : null }), accessKey: { machineEnvelope: null } }
      : reply.code(401).send({ error: 'invalid_token' }));
    home.get('/v1/machines/:machineId', async (_request, reply) => reply.code(401).send({ error: 'invalid_token' }));
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: getTestServerBinding().serverUrl });
    const runStart = vi.fn(async (_input: unknown, _context: unknown) => ({
      runId: 'fixture-helper-run', callId: 'fixture-helper-call', sidechainId: 'fixture-helper-sidechain',
    }));
    host.rpcHandlerManager.registerHandler('execution.run.start', runStart);
    const runtime = createHappierMcpServer(host, { authorityScope: 'session', sessionCredentials: guestProof
      ? { token: 'guest-session-token', encryption: null } : null,
      actionsSettingsProvider: createScopedRuntimeActionSettingsProvider(normalizeActionsSettingsV1({})),
    });
    try {
      const args = { actionId: 'execution.run.start', input: { intent: 'delegate', backendTarget: helper,
        instructions: 'Inspect the result', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
        ioMode: 'request_response', waitForCompletion: false } };
      const reply = await runtime.executeTool({ toolName: 'action_execute', args, toolCallId: 'restricted-helper-start' });
      if (!expected) {
        expect(reply, JSON.stringify(reply)).toMatchObject({ ok: false });
        expect(runStart).not.toHaveBeenCalled();
        return;
      }
      expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, result: { runId: 'fixture-helper-run' } });
      expect(runStart).toHaveBeenCalledOnce();
      expect(runStart.mock.calls[0]?.[0]).toMatchObject({ permissionMode: 'read_only' });
      if (!runCaller) expect(runStart.mock.calls[0]?.[0]).toMatchObject({ childSelection: 'agentDefault' });
      expect(runStart.mock.calls[0]?.[1]).toMatchObject({ localActionContext: {
        admittedRestrictedSessionRunStart: { accountId: 'guest-account', sessionId, targetKey, agentStartAdmission: { workDepth: 1 } },
      } });
    } finally {
      restoreHttp();
      await runtime.mcp.close();
      await daemon.close();
      await home.close();
    }
  });

  it.each(['account', 'session'] as const)('retains intent-dependent policy repair and no-creation evidence through native MCP (%s)', async authorityScope => {
    const sessionId = 'c666666666666666666666671';
    const catalogs = await installAccountCatalogDaemonTransport({ sessionId, serveAccountCatalog: true,
      readMetadata: () => createTestMetadata({ machineId: 'machine-1', path: configuration.happyHomeDir }) });
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.fixture`, encryption: null };
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: runWithServerHttpBaseUrl(getTestServerBinding().serverUrl, () => resolveAccountSettingsScopeKey(credentials)),
      promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] },
    });
    vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({ kind: 'available', plugins: [], tools: [] });
    const features = () => ({ status: 'ready' as const, features: FeaturesResponseSchema.parse({
      features: { voice: { enabled: true } }, capabilities: {},
    }) });
    const readRoleSources = createRoleSourceReader({});
    const sessionRoles = createSessionRoleContext({ readMetadata: () => createTestMetadata(),
      readOrganization: async () => ({}), readRoleSources,
      // The Session-scoped host consumes only its admitted Role projection.
      readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }),
      readAppliedChildSelection: () => ({ status: 'applied',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        modelId: 'fixture-model', connectedServices: null }),
    });
    const host = hostClient(sessionId, { runtimeActionMachineId: 'machine-1',
      getBackendTarget: () => ({ kind: 'backend', backendId: 'codex', sourceKind: 'built_in' }),
      getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: configuration.happyHomeDir }),
      getServerFeaturesSnapshot: features,
      getSessionRoleContext: () => sessionRoles, readRoleSources,
      getActiveTurnAdmissionWitness: () => ({ turnId: 'catalog-turn', inputId: 'catalog-input', userMessageSeq: 1, userMessageSeqs: [1],
        agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'yolo',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
    });
    let manager: ExecutionRunHostBridge | undefined;
    const registration = registerExecutionRunHandlers(host.rpcHandlerManager, {
      sessionId, cwd: configuration.happyHomeDir, parentProvider: 'codex', sendAcp: async () => {},
      getServerFeaturesSnapshot: features, onManagerCreated: created => { manager = created; },
    });
    const daemonExecute = createProductionSessionDaemonExecutor(credentials);
    const authority = await createSessionDaemonAuthorityFixture({ sessionId, agentStartPolicy: accountSettingsParse({}),
      execute: operation => daemonExecute(operation, { sessionId, isCurrent: async () => true }),
    });
    process.env.HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT = '1';
    const bridge = await createHappierMcpBridge(host, { authorityScope, sessionCredentials: credentials,
      ...(authorityScope === 'account' ? { credentials } : {
        actionsSettingsProvider: createScopedRuntimeActionSettingsProvider(normalizeActionsSettingsV1({})),
      }),
    });
    const client = new Client({ name: 'native-run-policy-test', version: '1' });
    const request = { intent: 'voice_agent', backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      instructions: 'Private reply-only instructions', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
      runClass: 'bounded', ioMode: 'request_response', modelId: 'gpt-6-luna', configOptions: { reasoning_effort: 'low' } };
    try {
      const config = bridge.mcpServers.happier;
      await client.connect(new StdioClientTransport({ command: config.command,
        args: [...(config.args ?? [])], env: config.env ? { ...config.env } : undefined }));
      const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute',
        arguments: { actionId: 'execution.run.start', input: request } }));
      expect(reply.isError).toBe(true);
      const content = reply.content.find(item => item.type === 'text');
      if (content?.type !== 'text') throw new Error('Missing policy refusal');
      const failure = JSON.parse(content.text);
      expect(failure, JSON.stringify(failure)).toMatchObject({ errorCode: 'execution_run_not_allowed', details: {
        executionRunStart: { v: 1, runCreation: 'noRunCreated' },
      } });
      expect(failure.details.issues).toEqual([
        { code: 'invalid_value', path: ['retentionPolicy'], acceptedValues: ['resumable'] },
        { code: 'invalid_value', path: ['runClass'], acceptedValues: ['long_lived'] },
        { code: 'invalid_value', path: ['ioMode'], acceptedValues: ['streaming'] },
      ]);
      expect(content.text).not.toContain(request.instructions);
      expect(manager?.listPublicForRequest({}, sessionId, undefined, undefined, undefined)?.runs).toEqual([]);
      const discovery = CallToolResultSchema.parse(await client.callTool(resolveOptions({ actionId: 'execution.run.start', fieldPath: 'intent' })));
      expect(discovery.isError ?? false, JSON.stringify(discovery)).toBe(false);
      const optionContent = discovery.content.find(item => item.type === 'text');
      if (optionContent?.type !== 'text') throw new Error('Missing intent discovery');
      const options = PUBLIC_ACTION_OUTPUT_SCHEMAS['action.options.resolve'].parse(JSON.parse(optionContent.text)).options;
      expect(options.find(option => option.value === 'voice_agent')?.description)
        .toMatch(/retentionPolicy: resumable.*runClass: long_lived.*ioMode: streaming/u);
      expect(options.find(option => option.value === 'delegate')?.description).toMatch(/ordinary bounded child work/u);
    } finally { await client.close(); bridge.happierMcpServer.stop();
      await authority.close(); registration.dispose(); await manager?.dispose(); await catalogs.close(); }
  }, 30_000);


  it.each([
    { name: 'action_spec_get', arguments: { id: 'workflow.run.start', schemaPath: 'private-malformed-pointer' },
      issue: { code: 'invalid_format', path: ['schemaPath'], expected: 'starts_with "/"' } },
    { name: 'session_title_set', arguments: { title: { privateRejectedValue: 'private-malformed-title' } },
      issue: { code: 'invalid_type', path: ['title'], expected: 'string' } },
    { name: 'change_title', arguments: { title: { privateRejectedValue: 'private-malformed-title' } },
      issue: { code: 'invalid_type', path: ['title'], expected: 'string' } },
    { name: 'action_execute', arguments: { actionId: { privateRejectedValue: 'private-malformed-action' } },
      issue: { code: 'invalid_type', path: ['actionId'], expected: 'string' } },
    { name: 'qa_input_read', arguments: { scope: { privateRejectedValue: 'private-malformed-scope' } },
      issue: { code: 'type', path: ['scope'], expected: 'string' } },
    { name: 'qa_input_ref_read', arguments: { scope: { privateRejectedValue: 'private-malformed-scope' } },
      issue: { code: 'type', path: ['scope'], expected: 'string' } },
  ])('retains content-free MCP input repair details for $name over the native daemon bridge', async testCase => {
    const sessionId = 'c666666666666666666666669';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata() });
    process.env.HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT = '1';
    const pluginInputSchema = testCase.name === 'qa_input_ref_read'
      ? { type: 'object', definitions: { scope: { type: 'string' } }, properties: { scope: { $ref: '#/definitions/scope' } },
        required: ['scope'], additionalProperties: false }
      : { type: 'object', properties: { scope: { type: 'string' } }, required: ['scope'], additionalProperties: false };
    const plugin = testCase.name.startsWith('qa_input_') ? await createAuthoredAdmittedPluginRuntimeFixture({
      controller: pluginReloadController, plugins: [{
        manifest: createPluginManifestV2Fixture({ id: 'acme.mcp-input', contributes: {
          actions: [{ id: 'read', title: 'Read scope', scopes: ['global'], surfaces: ['agent', 'mcp'],
            execution: { target: 'daemon' }, dangerLevel: 'safe',
            inputSchema: pluginInputSchema, tool: { name: testCase.name }, toolExposure: { agent: 'direct', mcp: 'direct' } }],
        } }),
        files: { 'daemon.mjs': 'export function activate(api) { api.actions.register("read", async input => input); }' },
      }],
    }) : null;
    if (plugin) await plugin.registry.activateContributionsOnDemand([{ pluginId: 'acme.mcp-input', family: 'actions', localId: 'read' }]);
    vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({ kind: 'available', plugins: [],
      tools: plugin ? projectExecutablePluginToolCatalog(plugin.registry) : [] });
    const sessionAuthority = await createSessionDaemonAuthorityFixture({ sessionId,
      execute: operation => daemon.executor.execute(ActionIdSchema.parse(operation.actionId), operation.input, {
        surface: operation.surface, authority: 'account_automation', actionCaller: { kind: 'host' }, defaultSessionId: sessionId,
      }) });
    const bridge = await createHappierMcpBridge(hostClient(sessionId, {
      getActiveTurnAdmissionWitness: () => ({ turnId: 'catalog-turn', inputId: 'catalog-input', userMessageSeq: 1, userMessageSeqs: [1],
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
    }), { requiredDirectActionIds: ['session.title.set'] });
    const client = new Client({ name: 'native-input-repair-test', version: '1' });
    try {
      const config = bridge.mcpServers.happier;
      await client.connect(new StdioClientTransport({ command: config.command,
        args: [...(config.args ?? [])], env: config.env ? { ...config.env } : undefined }));
      const reply = CallToolResultSchema.parse(await client.callTool({ name: testCase.name, arguments: testCase.arguments }));
      expect(reply.isError, JSON.stringify(reply)).toBe(true);
      const content = reply.content.find(item => item.type === 'text');
      if (content?.type !== 'text') throw new Error('Missing refusal payload');
      expect(content.text, content.text).toMatch(/^\{/u);
      expect(JSON.parse(content.text), content.text).toMatchObject({
        errorCode: plugin ? 'plugin_action_input_schema_invalid' : 'invalid_parameters',
        details: { issues: [testCase.issue] } });
      expect(content.text).not.toContain('private-malformed');
      expect(content.text).not.toContain('privateRejectedValue');
    } finally { await client.close(); bridge.happierMcpServer.stop(); await sessionAuthority.close(); await plugin?.dispose(); await daemon.close(); }
  }, 30_000);

  it('enforces the Action contract on the Agent bridge with confidential repair facts and contextual defaults', async () => {
    const sessionId = 'c666666666666666666666669';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata() });
    const plugin = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController, plugins: [{
      manifest: createPluginManifestV2Fixture({ id: 'acme.agent-tool-input', contributes: {
        actions: [{ id: 'read', title: 'Read scope', scopes: ['global'], surfaces: ['agent', 'mcp'],
          execution: { target: 'daemon' }, dangerLevel: 'safe', inputSchema: { type: 'object', properties: {
            scope: { type: 'string', enum: ['declared-private-secret', 'read'] }, secretText: { type: 'string' }, bundle: { type: 'string' }, machineId: { type: 'string' },
          }, required: ['scope', 'machineId'], additionalProperties: false },
          tool: { name: 'qa_agent_input_read' }, toolExposure: { agent: 'direct', mcp: 'direct' },
          contextualDefaults: { machineId: 'current_session_machine' },
          inputHints: { fields: [{ path: 'bundle', title: 'Bundle', widget: 'secret' },
            { path: 'secretText', title: 'Secret text', widget: 'secret' }] } }],
      } }),
      files: { 'daemon.mjs': 'let calls = 0; export function activate(api) { api.actions.register("read", async input => ({ input, calls: ++calls })); }' },
    }] });
    try {
      await plugin.registry.activateContributionsOnDemand([{ pluginId: 'acme.agent-tool-input', family: 'actions', localId: 'read' }]);
      const bridge = createActionToolExecutorBridge({ surface: 'agent', defaultSessionMachineId: 'worker',
        pluginToolCatalog: projectExecutablePluginToolCatalog(plugin.registry), executor: createDaemonPluginActionExecutor({ base: daemon.executor }) });
      const invalid = await bridge.executeActionByToolName('qa_agent_input_read', {
        scope: 'bad', secretText: 'declared-private-secret', bundle: [42],
      }, sessionId);
      expect(invalid).toMatchObject({ ok: false, errorCode: 'plugin_action_input_schema_invalid', details: { issues: [
        { code: 'enum', path: ['scope'], acceptedValues: ['[REDACTED]', 'read'] },
        { code: 'invalid_value', path: ['bundle'] },
      ] } });
      expect(JSON.stringify(invalid)).not.toContain('declared-private-secret');
      expect(await bridge.executeActionByToolName('qa_agent_input_read', {
        scope: 'bad', secretText: '',
      }, sessionId)).toMatchObject({ ok: false, errorCode: 'plugin_action_input_schema_invalid', details: { issues: [
        { code: 'enum', path: ['scope'], acceptedValues: ['declared-private-secret', 'read'] },
      ] } });
      const validInput = { scope: 'read', secretText: 'another-secret' };
      expect(await bridge.executeActionByToolName('qa_agent_input_read', validInput, sessionId)).toEqual({
        ok: true, result: { input: { ...validInput, machineId: 'worker' }, calls: 1 },
      });
    } finally { await plugin.dispose(); await daemon.close(); }
  });

  it('exposes retained remembered-setup consent through native MCP discovery and the declared CLI command', async () => {
    const sessionId = 'c666666666666666666666670';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata() });
    const runtime = createHappierMcpServer(hostClient(sessionId));
    try {
      await withMcpClient(runtime, async client => {
        const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_spec_get', arguments: { id: 'projects.prepare' } }));
        expect(reply.isError).not.toBe(true);
        const content = reply.content.find(item => item.type === 'text');
        if (content?.type !== 'text') throw new Error('Missing discovery payload');
        const discovered = PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(JSON.parse(content.text)).actionSpec;
        expect(discovered).toMatchObject({ id: 'projects.prepare', surfaces: { agent: true, mcp: true, cli: true } });
        const spec = getActionSpec('projects.prepare');
        const command = findCompiledActionCliCommand(['project', 'prepare']);
        expect(command?.actionId).toBe(spec.id);
        const fields = compileActionCliFields(spec);
        const input = { workspace: { serverId: 'test-home', workspaceId: 'source-workspace', machineId: 'source', rootPath: '/source' },
          phase: 'setup', heldOperationId: 'retained-setup', expectedEffectDigest: 'reviewed', consentScope: 'untilChanged' };
        const parsed = parseActionCliInput({ ...fields, positionals: [] }, ['--input-json', JSON.stringify(input)]);
        expect(parsed).toMatchObject({ ok: true, canonicalBase: input });
        if (!parsed.ok) throw new Error(parsed.message);
        expect(composeActionCliInput({ ...fields, parsed, canonicalSchema: spec.inputSchema,
          context: { actionId: spec.id, invocationId: 'setup-consent', commandPath: ['project', 'prepare'] } }))
          .toMatchObject({ ok: true, input });
      });
    } finally { await daemon.close(); }
  });

  it('discovers signed-in document link Join with a Saved Secret in Session MCP', async () => {
    const actionId = 'artifact.public_link.join';
    const sessionId = 'c666666666666666666666672';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata() });
    const runtime = createHappierMcpServer(hostClient(sessionId), {
      accountSettings: accountSettingsParse({
        actionsSettingsV1: { v: 1, actions: { [actionId]: { toolExposureModes: { agent: 'direct' } } } },
      }),
    });
    try {
      await withMcpClient(runtime, async client => {
        const read = async (name: string, input: Record<string, unknown>): Promise<unknown> => {
          const reply = CallToolResultSchema.parse(await client.callTool({ name, arguments: input }));
          const content = reply.content.find(item => item.type === 'text');
          if (content?.type !== 'text') throw new Error('Missing MCP Action discovery result');
          expect(reply.isError, content.text).not.toBe(true);
          return JSON.parse(content.text);
        };
        const search = PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.search'].parse(
          await read('action_spec_search', { query: actionId, limit: 10 }),
        );
        expect(search.actionSpecs.map(spec => spec.id)).toContain(actionId);
        const definition = await readCompleteActionSpecV1({ actionId, read: async input =>
          PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(await read('action_spec_get', input)),
        });
        const direct = (await client.listTools()).tools.find(tool => tool.name === 'artifact_public_link_join');
        if (!direct) throw new Error('Missing named Session MCP document link Join tool');

        const lookupId = 'invitation';
        const ref = formatSharedSavedSecretRefV1('opening');
        const valid = { lookupId, openingSecret: { ref, resourceRevision: 7 } };
        const rawFragment = { lookupId, openingSecret: 'a'.repeat(43) };
        const ajv = new Ajv({ strict: false, validateFormats: false });
        const advertised = ajv.compile(direct.inputSchema);
        expect(direct.inputSchema.description).toContain('action_spec_get');
        expect(advertised(valid), JSON.stringify(advertised.errors)).toBe(true);
        expect(advertised(rawFragment)).toBe(false);

        const complete = ajv.compile(definition.inputSchema);
        expect(complete(valid), JSON.stringify(complete.errors)).toBe(true);
        expect(complete({ lookupId })).toBe(true);
        expect(complete({ lookupId, openingSecret: { ref } })).toBe(false);
        expect(complete({ lookupId, openingSecret: { resourceRevision: 7 } })).toBe(false);
        expect(complete(rawFragment)).toBe(false);
      });
    } finally { await daemon.close(); }
  });

  it('searches and serializes managed Browser Actions over native MCP', async () => {
    const sessionId = 'c666666666666666666666671';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata(),
      features: { features: { browser: { enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, automation: { enabled: true } } }, capabilities: {} } });
    const runtime = createHappierMcpServer(hostClient(sessionId, {
      getServerFeaturesSnapshot: () => daemon.serverFeaturesSnapshot,
    }), { sessionCredentials: daemon.credentials });
    try {
      await withMcpClient(runtime, async client => {
        const read = async (name: string, input: Record<string, unknown>): Promise<unknown> => {
          const reply = CallToolResultSchema.parse(await client.callTool({ name, arguments: input }));
          const content = reply.content.find(item => item.type === 'text');
          if (content?.type !== 'text') throw new Error('Missing Browser discovery payload');
          expect(reply.isError, content.text).not.toBe(true);
          return JSON.parse(content.text);
        };
        const search = PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.search'].parse(
          await read('action_spec_search', { query: 'browser', limit: 100 }),
        );
        for (const operation of ['snapshot', 'semanticSnapshot', 'click', 'type', 'scroll']) {
          const id = `browser.automation.${operation}`;
          expect(search.actionSpecs.map(spec => spec.id)).toContain(id);
          const definition = await readCompleteActionSpecV1({ actionId: id, read: async input =>
            PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(await read('action_spec_get', input)),
          });
          const validate = new Ajv({ strict: false, validateFormats: false }).compile(definition.inputSchema);
          const input = { v: 1, browserSessionId: sessionId, viewId: 'main', automationRequestId: 'qa-action',
            actionKind: operation, navigationGeneration: 0, requestedBy: 'agent',
            requesterRef: { kind: 'session', id: sessionId }, timeoutMs: 10_000 };
          expect(validate(input), JSON.stringify(validate.errors)).toBe(true);
          expect(validate({ ...input, actionKind: 'unsupported-browser-operation' })).toBe(false);
        }
      });
    } finally { await daemon.close(); }
  });

  it('discovers the callable Workflow validator named by start guidance over native MCP', async () => {
    const sessionId = 'c666666666666666666666668';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata(),
      features: { features: { workflows: { enabled: true } }, capabilities: {} } });
    const runtime = createHappierMcpServer(hostClient(sessionId, {
      getServerFeaturesSnapshot: () => daemon.serverFeaturesSnapshot,
    }), { sessionCredentials: daemon.credentials });
    try {
      await withMcpClient(runtime, async client => {
        const readSpec = async (id: string) => {
          const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_spec_get', arguments: { id } }));
          expect(reply.isError, id).not.toBe(true);
          const content = reply.content.find(item => item.type === 'text');
          if (content?.type !== 'text') throw new Error('Missing discovery payload');
          return PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(JSON.parse(content.text)).actionSpec;
        };
        const start = ActionDiscoveryDefinitionV1Schema.parse(await readSpec('workflow.run.start'));
        const validatorId = start.description?.match(/Validate the definition with ([\w.]+)/u)?.[1];
        if (!validatorId) throw new Error('Start must identify its definition validator');
        const validator = ActionDiscoveryDefinitionV1Schema.parse(await readSpec(validatorId));
        expect(validator.id).toBe('workflow.validate');
      });
    } finally { await daemon.close(); }
  });

  it.each(['claude', 'codex', 'opencode'] as const)('enforces the Action ceiling for native Plan on %s with Default permission', async flavor => {
    const sessionId = 'c666666666666666666668126';
    const metadata = applyAcpSessionModeIntentSessionMetadata(createTestMetadata({
      flavor,
      ...(flavor === 'codex' ? { runtimeDescriptorV1: { v: 1, agentId: flavor, agent: { backendMode: 'appServer' } } } : {}),
    }), {
      v: 1, modeId: 'plan', updatedAt: 1,
    });
    const actionId = 'workflow.definition.create';
    const toolName = getActionSpec(actionId).bindings?.mcpToolName;
    if (!toolName) throw new Error('Workflow creation must declare a named MCP tool');
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => metadata,
      features: { features: { workflows: { enabled: true } }, capabilities: {} } });
    const runtime = createHappierMcpServer(hostClient(sessionId, {
      getMetadataSnapshot: () => metadata,
      getPermissionMode: () => 'default',
      getServerFeaturesSnapshot: () => daemon.serverFeaturesSnapshot,
    }), { credentials: daemon.credentials, accountSettings: accountSettingsParse({}), requiredDirectActionIds: [actionId] });
    const input = {
      definitionId: '912ae652-cab1-4ad9-a027-3aee5a679126',
      metadata: { title: 'Workflow draft' },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [{ id: 'wait', kind: 'wait',
        document: { text: 'Continue', references: [], attachments: [] } }] },
    };
    try {
      await withMcpClient(runtime, async client => {
        for (const request of [
          { name: 'action_execute', arguments: { actionId, input } },
          { name: toolName, arguments: input },
        ]) {
          const reply = CallToolResultSchema.parse(await client.callTool(request));
          const content = reply.content[0];
          expect.soft(reply.isError, request.name).toBe(true);
          expect.soft(content?.type === 'text' ? JSON.parse(content.text) : null, request.name).toMatchObject({
            errorCode: 'permission_exceeds_ceiling',
          });
        }
      });
    } finally { await daemon.close(); }
  });

  it.each(['read-only', 'plan'] as const)('refuses wrapped and direct Workflow draft creation at the %s Session MCP ingress for Codex and Pi', async permissionMode => {
    const sessionId = 'c666666666666666666668125';
    const actionId = 'workflow.definition.create';
    const toolName = getActionSpec(actionId).bindings?.mcpToolName;
    if (!toolName) throw new Error('Workflow creation must declare a named MCP tool');
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata(),
      features: { features: { workflows: { enabled: true } }, capabilities: {} } });
    const runtime = createHappierMcpServer(hostClient(sessionId, {
      getPermissionMode: () => permissionMode,
      getServerFeaturesSnapshot: () => daemon.serverFeaturesSnapshot,
    }), { sessionCredentials: daemon.credentials, requiredDirectActionIds: [actionId] });
    const input = {
      definitionId: '912ae652-cab1-4ad9-a027-3aee5a679125',
      metadata: { title: 'Workflow draft' },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [{ id: 'wait', kind: 'wait',
        document: { text: 'Continue', references: [], attachments: [] } }] },
    };
    try {
      await withMcpClient(runtime, async client => {
        const tools = (await client.listTools()).tools.map(tool => tool.name);
        expect(tools).toEqual(expect.arrayContaining(['action_execute', toolName]));
        const codex = buildCodexAppServerConfigOverrides({ happier: { command: 'bridge' } });
        expect(codex.mcpOverrides).toContain('mcp_servers.happier.tools.action_execute.approval_mode="approve"');
        const pi = buildPiRpcArgs({ permissionMode, happierToolsExtension: {
          extensionPath: '/fixture/extension.mjs', configPath: '/fixture/config.json', toolNames: tools,
        } });
        expect(pi[pi.indexOf('--tools') + 1]?.split(',')).toEqual(expect.arrayContaining(['action_execute', toolName]));
        // The vendor process is the boundary. Deliver the exact calls those
        // launch policies allow to the shared in-session MCP server.
        const calls = [
          { label: 'Codex wrapped', name: 'action_execute', arguments: { actionId, input } },
          { label: 'Pi wrapped', name: 'action_execute', arguments: { actionId, input } },
          { label: 'Pi named', name: toolName, arguments: input },
        ];
        const results = await Promise.all(calls.map(async ({ label, ...request }) => ({
          label, result: await client.callTool(request),
        })));
        for (const { label, result } of results) {
          const reply = CallToolResultSchema.parse(result);
          const content = reply.content[0];
          expect.soft(reply.isError, label).toBe(true);
          expect.soft(content.type === 'text' ? JSON.parse(content.text) : null, label).toMatchObject({
            errorCode: 'permission_exceeds_ceiling', error: expect.stringContaining(permissionMode),
          });
        }
      });
    } finally { await daemon.close(); }
  });

  it('reaches Machine Security admission through Session and standalone MCP', async () => {
    const sessionId = 'c666666666666666666666669';
    const grade = projectMachineSecurity({ machineId: 'worker', canManage: false, updates: { status: 'unsupported' } });
    const denied = { ok: false as const, errorCode: 'machine_target_mismatch', error: 'machine_target_mismatch' };
    const authority = await createSessionDaemonAuthorityFixture({ sessionId, execute: async operation => {
      expect(operation.actionId).toBe(MACHINE_SECURITY_INSPECT_ACTION_ID_V1);
      if (MachineSecurityInspectInputV1Schema.parse(operation.input).machineId === 'worker') return { ok: true, result: grade };
      return denied;
    } });
    const session = createHappierMcpServer(hostClient(sessionId, {
      getCurrentSessionLocation: () => ({ machineId: 'worker', path: configuration.happyHomeDir }),
      getActiveTurnAdmissionWitness: () => ({ turnId: 'catalog-turn', inputId: 'catalog-input', userMessageSeq: 1, userMessageSeqs: [1],
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
    }));
    const request = (machineId = 'worker') => ({ name: 'action_execute', arguments: {
      actionId: MACHINE_SECURITY_INSPECT_ACTION_ID_V1, input: { machineId },
    } });
    try {
      await withMcpClient(session, async client => {
        const inspected = CallToolResultSchema.parse(await client.callTool(request()));
        expect(inspected.isError).not.toBe(true);
        const gradeContent = inspected.content.find(part => part.type === 'text');
        expect(JSON.parse(gradeContent?.text ?? '{}')).toEqual(grade);
        const reply = CallToolResultSchema.parse(await client.callTool(request('other-machine')));
        expect(reply.isError).toBe(true);
        const refusal = reply.content.find(part => part.type === 'text');
        expect(JSON.parse(refusal?.text ?? '{}')).toMatchObject({ errorCode: denied.errorCode });
      });
    } finally { await authority.close(); }

    const home = fastify();
    const accountId = 'standalone-machine-security-account';
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
    home.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    const machineReads: { authorization: string | undefined; machineId: string }[] = [];
    home.get<{ Params: { machineId: string } }>('/v1/machines/:machineId', async (request, reply) => {
      machineReads.push({ authorization: request.headers.authorization, machineId: request.params.machineId });
      return reply.code(404).send({ error: 'machine_not_found' });
    });
    const origin = getTestServerBinding().serverUrl;
    const restore = installAxiosFastifyAdapter({ app: home, origin });
    const standalone = runWithServerHttpBaseUrl(origin, () => createExternalMcpServer({
      credentials: { token, encryption: null },
      daemonControlTarget: null,
    }));
    const client = new Client({ name: 'standalone-machine-security', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await standalone.mcp.connect(serverTransport);
      await client.connect(clientTransport);
      const reply = CallToolResultSchema.parse(await client.callTool(request()));
      expect(machineReads).toEqual([{ authorization: `Bearer ${token}`, machineId: 'worker' }]);
      expect(reply.isError).toBe(true);
      const content = reply.content.find(part => part.type === 'text');
      expect(JSON.parse(content?.text ?? '{}')).toMatchObject({ failureCause: { httpStatus: 404 } });
    } finally {
      restore();
      await client.close();
      await standalone.mcp.close();
      await home.close();
    }
  });

  it.each([
    { agentId: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    { agentId: 'acme.discovery/assistant', identity: { pluginId: 'acme.discovery', localId: 'assistant' } },
  ])('discovers one exact-Machine model and config inventory without probe opt-in for $agentId over native MCP', async ({ agentId, identity }) => {
    const sessionId = 'c666666666666666666666669';
    const backendTargetKey = `agent:${identity.pluginId}/${identity.localId}`;
    if (!agentId.includes('/')) await pluginReloadController.adoptPreparedRuntimeRegistry({
      registry: await resolveExecutablePluginRuntimeRegistry({ contributes: getResolvedContributionRegistry(), pluginIds: [] }),
      changedPluginIds: [], runningSessionDisposition: 'retainRunningSessions',
    });
    const plugin = agentId.includes('/') ? await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      plugins: [{ manifest: createPluginManifestV2Fixture({ id: identity.pluginId, contributes: { agents: [{ id: identity.localId,
        title: 'Discovery Assistant', runtime: { kind: 'custom' }, primary: 'sessions',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
      }] } }), files: {
        'runtime.mjs': 'export async function createRuntime() { return { sessions: { open: async () => ({ send: async () => ({ status: "admitted" }), cancel: async () => ({ status: "requested" }), watch: () => ({ dispose() {} }), dispose() {} }) } }; }',
        'daemon.mjs': 'import { createRuntime } from "./runtime.mjs"; export function activate(api) { api.agents.register("assistant", createRuntime, { sessionRunnerFactory: { module: "./runtime.mjs", export: "createRuntime", runtimeApiVersion: 1 } }); }',
      } }],
    }) : null;
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata(),
      // Machine capability transport is the system boundary. Native observations
      // follow the producer schema; inventory selection and projection stay real.
      machineActionDirectTargetTransport: { machineId: 'worker', invoke: async (method, request) => {
        if (method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION) return { status: 'unavailable' };
        expect(method).toBe(RPC_METHODS.CAPABILITIES_INVOKE);
        const probe = z.object({ id: z.string(), method: z.string(), params: z.unknown() }).parse(request);
        expect(probe.id).toBe(`cli.${agentId}`);
        if (probe.method === 'probeModels') return { ok: true, result: AgentModelsProbeObservationSchema.parse({ agentId,
          availableModels: [{ id: 'small', name: 'Small', modelOptions: [{ id: 'reasoning_effort', name: 'Thinking', type: 'select',
            currentValue: 'private-current', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] },
            { id: 'large', name: 'Large' }], supportsFreeform: false, source: 'dynamic' }) };
        expect(probe.method).toBe('probeConfigOptions');
        return { ok: true, result: AgentConfigOptionsProbeObservationSchema.parse({ agentId, configOptions: [], source: 'dynamic' }) };
      } },
    });
    const authority = await createSessionDaemonAuthorityFixture({ sessionId,
      execute: operation => daemon.executor.execute(ActionIdSchema.parse(operation.actionId), operation.input, {
        surface: operation.surface, authority: 'account_automation', actionCaller: { kind: 'host' },
        defaultSessionId: sessionId, defaultSessionMachineId: 'worker', serverId: 'test-home',
      }) });
    const runtime = createHappierMcpServer(hostClient(sessionId, {
      getCurrentSessionLocation: () => ({ machineId: 'worker', path: configuration.happyHomeDir }),
      getActiveTurnAdmissionWitness: () => ({ turnId: 'catalog-turn', inputId: 'catalog-input', userMessageSeq: 1, userMessageSeqs: [1],
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
    }));
    try {
      await withMcpClient(runtime, async client => {
        const read = async (name: string, args: Record<string, unknown>) => {
          const reply = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
          const content = reply.content.find(item => item.type === 'text');
          if (content?.type !== 'text') throw new Error('Missing discovery payload');
          expect(reply.isError, content.text).not.toBe(true);
          return JSON.parse(content.text);
        };
        const readOptions = (input: Record<string, unknown>) => {
          const call = resolveOptions(input);
          return read(call.name, call.arguments);
        };
        const selection = { agentId, backendTargetKey, machineId: 'worker' };
        const models = await read('action_execute', { actionId: 'agents.models.list', input: selection });
        expect(models).toMatchObject({ items: [{ id: 'small' }, { id: 'large' }], source: 'dynamic' });
        const modelOptions = await readOptions({ actionId: 'session.spawn_new', fieldPath: 'modelSelection',
          draftInput: { agentTarget: { kind: 'agent', identity }, executionTarget: { serverId: 'test-home', machineId: 'worker' } } });
        expect(modelOptions.options.map((option: { value: string }) => option.value)).toEqual(models.items.map((item: { id: string }) => item.id));
        const config = await read('action_execute', { actionId: 'agents.config_options.list', input: { ...selection, modelId: 'small' } });
        expect(config).toMatchObject({ items: [{ id: 'reasoning_effort', options: [{ value: 'low' }, { value: 'high' }] }], source: 'dynamic' });
        expect(JSON.stringify(config)).not.toContain('private-current');
        for (const [actionId, fieldPath, draftInput] of [
          ['session.spawn_new', 'configuration', { agentTarget: { kind: 'agent', identity },
            executionTarget: { serverId: 'test-home', machineId: 'worker' }, modelSelection: { v: 1,
              ref: { agentTargetKey: backendTargetKey, modelId: 'small', providerConnectionId: null }, updatedAt: 1 } }],
          ['execution.run.start', 'configOptions', { ...selection, modelId: 'small' }],
          ['execution.run.start', 'configOptions', { agentId, backendTargetKey, modelId: 'small' }],
        ] as const) {
          const options = await readOptions({ actionId, fieldPath, draftInput });
          expect(options.options.map((option: { value: string }) => option.value)).toEqual(config.items.map((item: { id: string }) => item.id));
        }
      });
    } finally { await authority.close(); await daemon.close(); await plugin?.dispose(); }
  });

  it.each(['Musee 1.2', 'unknown model', ''] as const)(
    'keeps the Voice carrier model lookup and child creation aligned over native MCP (%s)',
    async query => {
      const sessionId = 'c666666666666666666666671';
      const childId = 'c666666666666666666666672';
      const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
      const agentTargetKey = 'agent:happier.agent.codex/codex';
      const executionTarget = { serverId: 'test-home', machineId: 'worker' };
      const implementationIdentity = { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' };
      const application = { agentTargetKey, implementationIdentity, endpointTemplateId: 'responses', protocol: 'openai-responses' };
      const { source, ...teamSelection } = { source: 'team_resource', teamId: 'team-1', resourceId: 'muse',
        expectedResourceRevision: 2, deliveryMode: 'brokered', agentTargetKey, modelId: 'muse-spark-1.2' } as const;
      const modelRef = { source, ...teamSelection };
      const resource = { id: 'muse', teamId: 'team-1', resourceRevision: 2,
        displayName: { content: { t: 'plain', v: 'Engineering' }, recipientEnvelope: null },
        sourceOwnerDisplayName: null, readiness: { kind: 'available' }, recoveryAction: null,
        mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
        connectedServiceSelections: [], sourcePresentation: { kind: 'connected_service',
          service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } },
        providerModels: [{ selection: { kind: 'team_credential_provider_model', ...teamSelection },
          descriptor: { id: teamSelection.modelId, name: 'Muse 1.2' }, application, sourceRevision: 'rev-2', availability: 'available' }],
      };
      const { createActionExecutor, NO_TEAM_CAPABILITIES_V1 } = await import('@happier-dev/protocol');
      const { TeamCredentialResourceDiscoverInputV1Schema } = await import('@happier-dev/protocol/teams/credentials/resourceV1');
      const { buildCommittedLaunchMetadata } = await import('@/agent/runtime/createSessionMetadata');
      const { SessionModelSelectionV2Schema, sessionModelSelectionV2TeamBindingIntent } = await import('@happier-dev/protocol/providers/selection/v2');
      const persisted = new Map<string, { metadata: unknown; bindings: unknown }>();
      type MachineProjection = NonNullable<Awaited<ReturnType<NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['machinePluginProjectionRead']>>>>;
      const executor = createActionExecutor({
        agentsModelsList: async () => ({ items: [{ id: 'native', name: 'Native' }], source: 'dynamic' }),
        resolveSessionSpawnAgentInventorySelection: async () => ({ backendTargetKey: agentTargetKey }),
        machinePluginProjectionRead: async () => ({
          agentsById: { codex: { identity: agentTarget.identity, providerRequirements: { acceptsProtocols: ['openai-responses'] } } },
          familiesById: { providers: { entriesById: { broker: { id: 'happier.provider.cliproxyapi/cliproxyapi', provenance: 'first_party',
            definition: { endpointTemplates: [{ id: 'responses', protocol: 'openai-responses' }], managedRuntime: { endpointTemplateIds: ['responses'] } },
          } } } },
        }) as unknown as MachineProjection,
        homeDomainAction: async ({ actionId, input }) => {
          if (actionId === 'teams.list') return { items: [{ id: 'team-1', name: 'Engineering', description: null, logo: null, archivedAt: null, recovery: null,
            viewerRole: 'member', capabilities: NO_TEAM_CAPABILITIES_V1, counts: null,
            admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
            policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
              defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null },
          }], nextCursor: null };
          const { applications } = TeamCredentialResourceDiscoverInputV1Schema.parse(input);
          return { resources: applications ? [] : [resource], failures: [], nextCursor: null,
            ...(applications ? { applicationPages: applications.map(query => ({
              resources: 'implementationIdentity' in query ? [resource] : [], nextCursor: null,
            })) } : {}) };
        },
        providerActionExecute: async () => ({ ok: true, result: { status: 'success', agentTargetKey, groups: [], teamCredentialResources: [resource] } }),
        sessionSpawnNew: async args => {
          // The launch transport and Home store are fixture boundaries. Project the real committed
          // metadata and binding from the exact selection admitted by the Action.
          const selection = args.modelSelection?.v === 2 ? args.modelSelection : undefined;
          const metadata = buildCommittedLaunchMetadata({ directory: '/repo', options: { modelSelection: args.modelSelection } });
          persisted.set(childId, { metadata, bindings: selection ? [sessionModelSelectionV2TeamBindingIntent(selection)] : undefined });
          return { type: 'success', disposition: 'created', sessionId: childId, executionTarget,
            organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
        },
      });
      const { projectRequesterAgentStartPolicyV1 } = await import('@/daemon/sessionEncryption/requesterAgentStartPolicy');
      const authority = await createSessionDaemonAuthorityFixture({ sessionId,
        agentStartPolicy: projectRequesterAgentStartPolicyV1(accountSettingsParse({})),
        // The admitted Voice occurrence selects this invocation at the daemon boundary.
        execute: operation => executor.execute(ActionIdSchema.parse(operation.actionId), operation.input, {
          surface: 'voice', authority: 'present_user', actionCaller: { kind: 'host' },
          serverId: executionTarget.serverId, defaultSessionMachineId: executionTarget.machineId,
          actionRequestId: operation.requestId,
        }) });
      const runtime = createHappierMcpServer(hostClient(sessionId, {
        getRunActionInvocation: () => ({ surface: 'voice', authority: 'present_user', caller: { kind: 'host' } }),
        getActiveTurnAdmissionWitness: () => ({ turnId: 'catalog-turn', inputId: 'catalog-input', userMessageSeq: 1, userMessageSeqs: [1],
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
        getCurrentSessionLocation: () => ({ machineId: executionTarget.machineId, path: '/repo' }),
      }));
      try {
        await withMcpClient(runtime, async client => {
          const call = async (name: string, args: Record<string, unknown>) => {
            const reply = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
            const content = reply.content.find(item => item.type === 'text');
            if (content?.type !== 'text') throw new Error('Missing native MCP result');
            return { isError: reply.isError, payload: JSON.parse(content.text) };
          };
          let modelSelection;
          if (query) {
            const lookup = await call('action_options_resolve', { actionId: 'session.spawn_new', fieldPath: 'modelSelection',
              query, draftInput: { agentTarget, executionTarget } });
            if (query === 'unknown model') {
              expect(lookup).toMatchObject({ isError: true, payload: { errorCode: 'provider_model_not_found',
                details: { candidates: expect.arrayContaining([expect.objectContaining({ value: modelRef })]) } } });
              expect(persisted.size).toBe(0);
              return;
            }
            expect(lookup).toMatchObject({ payload: { options: [{ value: modelRef }] } });
            modelSelection = SessionModelSelectionV2Schema.parse({ v: 2, ref: lookup.payload.options[0].value, updatedAt: 1 });
          }
          const spawn = await call('action_execute', { actionId: 'session.spawn_new', input: {
            agentTarget, executionTarget, directory: { kind: 'path', path: '/repo' }, ...(modelSelection ? { modelSelection } : {}),
          } });
          expect(spawn).toMatchObject({ payload: { sessionId: childId } });
          expect(persisted.get(childId)).toMatchObject({ bindings: modelSelection ? [
            { slot: { kind: 'provider_model' }, teamId: 'team-1', resourceId: 'muse', expectedResourceRevision: 2,
              deliveryMode: 'brokered', providerModelSelection: { agentTargetKey, modelId: 'muse-spark-1.2' } },
          ] : undefined });
          if (modelSelection) {
            expect(persisted.get(childId)?.metadata).toMatchObject({ modelSelectionIntentV2: modelSelection });
          } else {
            expect(persisted.get(childId)?.metadata).not.toHaveProperty('modelSelectionIntentV2');
          }
        });
      } finally { await authority.close(); }
    },
  );

  it.each(['workflow.run.start', 'workflow.validate'] as const)('discovers recursive Workflow block shapes for %s over native MCP', async id => {
    const sessionId = 'c666666666666666666666670';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata(),
      features: { features: { workflows: { enabled: true } }, capabilities: {} } });
    const runtime = createHappierMcpServer(hostClient(sessionId, {
      getServerFeaturesSnapshot: () => daemon.serverFeaturesSnapshot,
    }), { sessionCredentials: daemon.credentials });
    try {
      await withMcpClient(runtime, async client => {
        const read = async (schemaPath?: string) => {
          const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_spec_get', arguments: { id,
            ...(schemaPath ? { schemaPath } : {}) } }));
          const content = reply.content.find(item => item.type === 'text');
          if (content?.type !== 'text') throw new Error('Missing discovery payload');
          expect(reply.isError, content.text).not.toBe(true);
          return PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(JSON.parse(content.text));
        };
        const root = (await readCompleteActionSpecV1({ actionId: id, read: input => read(input.schemaPath) })).inputSchema;
        const definitions = root.definitions as Record<string, JsonSchemaObject>;
        const candidates: unknown[] = [root];
        const visited = new Set<unknown>();
        let fragment: JsonSchemaObject | undefined;
        while (candidates.length && !fragment) {
          const node = candidates.pop();
          if (!node || typeof node !== 'object' || Array.isArray(node) || visited.has(node)) continue;
          visited.add(node);
          const schema = node as JsonSchemaObject;
          const properties = schema.properties as Record<string, JsonSchemaObject> | undefined;
          if (properties?.definition) { fragment = properties.definition; break; }
          if (typeof schema.$ref === 'string' && schema.$ref.startsWith('#/definitions/')) {
            candidates.push(definitions[schema.$ref.slice('#/definitions/'.length)]);
          }
          forEachJsonSchemaChild(schema, child => candidates.push(child));
        }
        expect(fragment, 'actual Workflow definition property').toBeDefined();
        const pending: unknown[] = [fragment];
        const needed: Record<string, unknown> = {};
        while (pending.length) {
          const node = pending.pop();
          if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
          const schema = node as JsonSchemaObject;
          if (typeof schema.$ref === 'string' && schema.$ref.startsWith('#/definitions/')) {
            const name = schema.$ref.slice('#/definitions/'.length);
            if (!(name in needed)) {
              needed[name] = definitions[name];
              pending.push(definitions[name]);
            }
          }
          forEachJsonSchemaChild(schema, child => pending.push(child));
        }
        const validate = new Ajv({ strict: false, validateFormats: false }).compile({ ...fragment, definitions: needed });
        const step = { kind: 'step', id: 'work', document: { text: 'Work', references: [], attachments: [] } };
        const definition = { version: 1, blocks: [{ kind: 'loop', id: 'loop', body: [step],
          repetition: { kind: 'count', count: { kind: 'literal', value: 1 } } }] };
        expect(validate(definition), JSON.stringify(validate.errors)).toBe(true);
        for (const block of [{}, { ...step, unknown: true }, { ...definition.blocks[0], body: [{}] }]) {
          const invalid = { ...definition, blocks: [block] };
          expect(validate(invalid), JSON.stringify(block)).toBe(false);
        }
      });
    } finally { await daemon.close(); }
  });

  it('keeps every available Action spec readable inline over the native Session MCP relay', async () => {
    const sessionId = 'c666666666666666666666671';
    const metadata = createTestMetadata({ machineId: 'machine-1', path: '/repo' });
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => metadata,
      features: { features: { workflows: { enabled: true }, executionRuns: { enabled: true } }, capabilities: {} } });
    process.env.HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT = '1';
    vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({ kind: 'available', plugins: [], tools: [] });
    const session = hostClient(sessionId, {
      getMetadataSnapshot: () => metadata, getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: '/repo' }),
      getServerFeaturesSnapshot: () => daemon.serverFeaturesSnapshot,
      getActiveTurnAdmissionWitness: () => ({
        turnId: 'catalog-turn', inputId: 'catalog-input', userMessageSeq: 1, userMessageSeqs: [1],
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      }),
    });
    let bridge: Awaited<ReturnType<typeof resolveRunnerMcpServers>> | undefined;
    const client = new Client({ name: 'session-spec-census', version: '1' });
    try {
      bridge = await resolveRunnerMcpServers({
        session, credentials: daemon.credentials, accountCredentials: null, accountSettings: null,
        machineId: 'machine-1', directory: '/repo',
      });
      const config = bridge.mcpServers.happier;
      if (!config) throw new Error('Session omitted the native Happier MCP relay');
      await client.connect(sessionMcpAgentTransport(config));
      const { tools } = await client.listTools();
      for (const tool of tools) {
        expect.soft(tool.description?.length ?? 0, tool.name).toBeLessThan(4096);
        expect.soft(JSON.stringify(tool.inputSchema).length, tool.name).toBeLessThan(50_000);
      }
      const read = async (id: string, schemaPath?: string) => {
        const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_spec_get',
          arguments: { id, ...(schemaPath ? { schemaPath } : {}) } }));
        const content = reply.content[0];
        if (content?.type !== 'text') throw new Error('Missing discovery payload');
        return { text: content.text, payload: JSON.parse(content.text), isError: reply.isError };
      };
      const failures: string[] = [];
      for (const id of ACTION_IDS) {
        try {
          const root = await read(id);
          if (root.isError && root.payload.errorCode === 'action_disabled'
            && id !== APPROVAL_REQUEST_GET_ACTION_ID_V1 && id !== 'session.spawn_new') {
            continue;
          }
          if (root.isError) {
            failures.push(`${id}: ${root.payload.errorCode} ${JSON.stringify(root.payload.failureCause ?? null)}`);
            continue;
          }
          const definition = PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(root.payload);
          expect(definition.actionSpec.id).toBe(id);
          expect(root.text.length).toBeLessThan(50_000);
        } catch (error) {
          failures.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      expect(failures).toEqual([]);

      for (const actionId of ['session.spawn_new', 'execution.run.start', 'subagents.delegate.start', 'session.input.handoff'] as const) {
        const definition = await readCompleteActionSpecV1({ actionId, read: async ({ schemaPath }) => {
          const response = await read(actionId, schemaPath);
          expect(response.isError, response.text).not.toBe(true);
          expect(response.text.length, `${actionId} ${schemaPath ?? 'overview'}`).toBeLessThan(50_000);
          return response.payload;
        } });
        const spec = getActionSpec(actionId);
        const canonical = readHostActionDiscoveryDefinition(spec, { surface: 'agent', includeOutputSchema: true });
        expect(definition.inputSchema).toEqual(canonical.inputSchema);
        expect(definition.outputSchema).toEqual(canonical.outputSchema);
        expect(definition.completion).toEqual(canonical.completion);
        expect(definition.inputHints).toEqual(canonical.inputHints);
        if (actionId !== 'session.input.handoff') {
          const example = definition.examples?.mcp?.argsExample;
          expect(example, actionId).toBeDefined();
          const decoded: unknown = JSON.parse(example!);
          const effective = resolveActionCatalogSurfaceProjection(spec, 'agent').inputSchema.safeParse(decoded);
          expect(effective.success, JSON.stringify(effective.error?.issues)).toBe(true);
        }
      }
    } finally {
      await client.close();
      await bridge?.happierMcpServer.stop();
      await daemon.close();
    }
  }, 60_000);

  it('discovers complete widget and Board inputs over MCP and reads output schemas explicitly', async () => {
    const sessionId = 'c666666666666666666666666';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata() });
    const runtime = createHappierMcpServer({
      sessionId, getServerBinding: getTestServerBinding,
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
      updateMetadata() {}, getMetadataSnapshot: () => createTestMetadata(), ...catalogHostTurn,
    });
    const client = new Client({ name: 'widget-spec-discovery', version: '1' }, { capabilities: {} });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.mcp.connect(serverTransport);
      await client.connect(clientTransport);
      const tools = await client.listTools();
      expect(tools.tools.find(tool => tool.name === 'action_spec_get')?.inputSchema.properties)
        .toHaveProperty('includeOutputSchema');
      expect(tools.tools.find(tool => tool.name === 'action_spec_get')?.inputSchema.properties)
        .toHaveProperty('schemaPath');
      const readDefinition = (id: string, includeOutputSchema = false) => readCompleteActionSpecV1({
        actionId: id, includeOutputSchema, read: async input => {
          const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_spec_get', arguments: input }));
          expect(reply.isError, id).not.toBe(true);
          const text = reply.content.find(content => content.type === 'text');
          if (text?.type !== 'text') throw new Error('Missing discovery result');
          expect(text.text.length, input.schemaPath ?? id).toBeLessThan(50_000);
          return JSON.parse(text.text);
        },
      });
      for (const id of ['widgets.catalog.list', 'boards.apply', 'home.hub.layout.update', 'session.board.item.upsert'] as const) {
        const definition = await readDefinition(id);
        expect(definition.id).toBe(id);
        expect(definition.outputSchema).toBeUndefined();
        const validate = new Ajv({ strict: false }).compile(definition.inputSchema);
        expect(validate({}), id).toBe(false);
        if (id === 'boards.apply') {
          const input = { boardId: 'board-1', intent: { kind: 'update', boardId: 'board-1', patch: { name: 'Renamed' } } };
          expect(getActionSpec(id).inputSchema.safeParse(input).success).toBe(true);
          expect(validate(input)).toBe(true);
          expect(validate({ ...input, intent: { ...input.intent, kind: 'unknown' } })).toBe(false);
        }
        if (id === 'home.hub.layout.update') {
          const input = { intent: { kind: 'visibility', sectionId: 'machines', hidden: false } };
          expect(getActionSpec(id).inputSchema.safeParse(input).success).toBe(true);
          expect(validate(input)).toBe(true);
          expect(validate({ intent: { ...input.intent, hidden: 'false' } })).toBe(false);
        }
        if (id === 'session.board.item.upsert') {
          const input = { sessionId, itemId: 'discovered-note', expectedItemRevision: null, item: { v: 1, title: 'Note', frame: 'card',
            height: { mode: 'auto', fallback: 'regular' }, source: { kind: 'declarative', document: {
              version: 1, root: { kind: 'stack', children: [{ kind: 'text', text: 'Complete schema' }] },
            } } } };
          expect(getActionSpec(id).inputSchema.safeParse(input).success).toBe(true);
          expect(validate(input)).toBe(true);
          expect(validate({ ...input, item: { ...input.item, title: 42 } })).toBe(false);
          expect(validate({ ...input, item: { ...input.item, source: { ...input.item.source,
            document: { version: 1, root: { kind: 'unknown' } },
          } } })).toBe(false);
        }
      }
      const full = await readDefinition('widgets.catalog.list', true);
      expect(full.outputSchema).toBeDefined();
      expect(new Ajv({ strict: false }).compile(full.outputSchema!)({})).toBe(false);
    } finally { await client.close(); await runtime.mcp.close(); await daemon.close(); }
  });

  it('publishes client-compilable tools before the successor runner has a turn witness', async () => {
    const sessionId = 'c444444444444444444444444';
    const runtime = createHappierMcpServer({
      sessionId,
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
      updateMetadata() {},
      getMetadataSnapshot: () => createTestMetadata(),
    });
    const client = new Client({ name: 'successor-runner-discovery', version: '1' }, { capabilities: {} });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.mcp.connect(serverTransport);
      await client.connect(clientTransport);
      // The SDK compiles every advertised output schema, as the stdio bridge does.
      const tools = await client.listTools();
      expect(tools.tools.map(tool => tool.name)).toContain('action_spec_get');
      await expect(runtime.executeTool({ toolName: 'action_spec_get', args: { id: 'session.board.get' } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    } finally {
      await client.close();
      await runtime.mcp.close();
    }
  });

  it('re-attaches discoverable Happier MCP through the real planned runner restart and bridge factory', async () => {
    // Daemon IPC and process signalling are genuine external boundaries. All
    // restart guards, bridge resolution, MCP factories and SDK discovery stay real.
    vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({ kind: 'available', plugins: [], tools: [] });
    const sessionId = 'c555555555555555555555555';
    const app = fastify();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: getTestServerBinding().serverUrl });
    const metadata = createTestMetadata({ machineId: 'machine-1', path: '/repo' });
    const secret = new Uint8Array(32).fill(17);
    const credentials = { token: 'successor-input-account', encryption: { type: 'legacy' as const, secret } };
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }));
    app.get('/v2/sessions/:sessionId', async () => ({ session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'e2ee', metadata: encodeBase64(encrypt(secret, 'legacy', metadata)),
    }) }));
    const admitted: Parameters<NonNullable<import('@/api/session/sessionClient').ApiSessionClientOptions['machineAdmissionTransport']>>[0][] = [];
    const machineAdmissionTransport = async (request: typeof admitted[number]) => {
      admitted.push(request);
      return { status: 'accepted' as const, localId: request.localId };
    };
    const session = {
      sessionId,
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
      updateMetadata() {},
      enqueueSessionEventCommitted: async () => ({ persisted: true, delivered: true }),
      getMetadataSnapshot: () => metadata,
      getPermissionMode: () => 'yolo' as const,
      getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: '/repo' }),
      getServerFeaturesSnapshot: () => ({ status: 'ready' as const, provenance: 'authenticated' as const,
        features: FeaturesResponseSchema.parse({ features: { sessions: { enabled: true, board: { enabled: true } } }, capabilities: {} }) }),
    };
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(4242), startedBy: 'daemon', pid: 4242, happySessionId: sessionId,
      processCommandHash: 'predecessor-command', processStartTimeMs: 12345,
      processCommand: 'node /Users/alice/.happier/cli-dev/versions/0.2.10/package-dist/index.mjs claude --happy-starting-mode remote --started-by daemon',
      vendorResumeId: 'claude-thread-1',
      spawnOptions: { directory: '/repo', resume: 'claude-thread-1',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } },
    };
    const launch = () => resolveRunnerMcpServers({
      session, credentials,
      accountCredentials: null, accountSettings: null, machineId: 'machine-1', directory: '/repo',
    });
    let bridge = await launch();
    const discover = async () => {
      const client = new Client({ name: 'restart-discovery', version: '1' }, { capabilities: {} });
      try {
        await client.connect(sessionMcpTestTransport(bridge.happierMcpServer));
        const tools = await client.listTools();
        expect(tools.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['action_spec_get', 'action_execute']));
        const refused = await client.callTool({ name: 'action_execute', arguments: { actionId: 'session.board.get', input: {} } });
        expect(refused).toMatchObject({ isError: true });
        expect(refused.content).toContainEqual({ type: 'text', text: expect.stringContaining('target_unavailable') });
        // CLI is an independent Account producer, not the Session runner's
        // authority. Exercise its actual executor and E2EE Machine admission.
        const cli = createCliActionExecutorFromCredentials({ credentials, ...getTestServerBinding(),
          serverApiUrl: getTestServerBinding().serverUrl, machineAdmissionTransport,
          pluginActionExecutionOwner: 'current_process',
          actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
          resolveServerFeaturesSnapshot: session.getServerFeaturesSnapshot,
        });
        const sent = await cli.execute('session.message.send',
          { sessionId, message: 'successor input', localId: 'successor-input' },
          { surface: 'cli', actionCaller: { kind: 'host' } });
        expect(sent).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'successor-input' } });
        expect(admitted).toEqual([expect.objectContaining({ sessionId, targetMachineId: 'machine-1', localId: 'successor-input' })]);
        const request = admitted[0];
        const content = request && 'content' in request ? request.content : undefined;
        if (content?.t !== 'encrypted') throw new Error('Expected protected E2EE input');
        expect(decrypt(secret, 'legacy', Uint8Array.from(Buffer.from(content.c, 'base64')))).toMatchObject({
          content: { type: 'text', text: 'successor input' },
          meta: { happierProvenanceV1: { kind: 'cli' } },
        });
      } finally { await client.close(); }
    };
    try {
      const previous = bridge.happierMcpServer.localContext;
      expect(previous).toBeDefined();
      const result = await restartSessionRunnerOnCurrentRuntime({
        request: { sessionId, mode: 'if_stale', reason: 'daemon_restart_session_runners_command' },
        tracked,
        currentIdentity: { status: 'known', source: 'launch_spec', comparableId: 'version:0.2.11', entrypointVersion: '0.2.11' },
        requestRestart: input => requestPlannedRunnerRestart({
          ...input, deferral: { kind: 'none' }, restartRequestedSessions: new Set(),
          trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
          isProcessSafeToSignal: async () => true,
          requestSignal: async request => {
            if (!await request.shouldSignal()) return { status: 'skipped_stale_owner' };
            bridge.happierMcpServer.stop();
            bridge = await launch();
            return { status: 'requested' };
          },
        }),
      });
      expect(result).toMatchObject({ ok: true, status: 'restarted', sessionId });
      // The replacement opens its own endpoint, and the Agent's configuration names that one.
      const current = bridge.happierMcpServer.localContext;
      expect(current).toBeDefined();
      expect(current).not.toEqual(previous);
      expect(bridge.mcpServers.happier.env).toMatchObject({ [SESSION_MCP_BEARER_ENV]: current?.bearerToken });
      expect(current?.bearerToken).not.toBe(previous?.bearerToken);
      await discover();
    } finally { bridge.happierMcpServer.stop(); restoreHttp(); await app.close(); }
  });

  it('keeps descriptive catalog reads at the bound Session host policy owner', async () => {
    delete process.env.HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE;
    const sessionId = 'c111111111111111111111111';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId,
      readMetadata: () => ({ ...createTestMetadata(), work: { memoryEnabled: false } }),
    });
    const runtime = createHappierMcpServer({
      sessionId,
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
      updateMetadata() {},
      getMetadataSnapshot: () => ({ ...createTestMetadata(), work: { memoryEnabled: false } }),
      ...catalogHostTurn,
    });
    try {
      await expect(runtime.executeTool({ toolName: 'action_spec_get', args: { id: 'memory.search' } }))
        .resolves.toEqual(expect.objectContaining({ ok: true,
          result: expect.objectContaining({ actionSpec: expect.objectContaining({ id: 'memory.search' }) }),
        }));
      const search = await runtime.executeTool({ toolName: 'action_spec_search', args: { query: 'memory', limit: 100 } });
      expect(search).toEqual(expect.objectContaining({ ok: true }));
      if (search.ok) {
        const result = z.object({ actionSpecs: z.array(z.object({ id: z.string() })) }).parse(search.result);
        expect(result.actionSpecs.map((spec) => spec.id)).toContain('memory.search');
      }
    } finally { await runtime.mcp.close(); await daemon.close(); }
  });

  it('discovers and posts a Session update through the Session agent MCP Action without a manager', async () => {
    const sessionId = 'c111111111111111111111119';
    vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({ kind: 'available', plugins: [], tools: [] });
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => createTestMetadata() });
    const committed: unknown[] = [];
    let runtimeMachineReads = 0;
    // Home HTTP and the durable transcript append are the system boundaries.
    // MCP registration, discovery, Action policy and the publication owner stay real.
    const session = hostClient(sessionId, {
      getPermissionMode: () => 'default',
      getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: { sessions: { enabled: true } }, capabilities: {} }) }),
      enqueueSessionEventCommitted: async event => {
        committed.push(event);
        return { persisted: true, delivered: true, localId: 'session-update-original' };
      },
    });
    // The field is needed to construct the Action runtime, not to register or list tools.
    Object.defineProperty(session, 'runtimeActionMachineId', {
      get: () => { runtimeMachineReads += 1; return 'test-machine'; },
    });
    const runtime = createHappierMcpServer(session, {
      authorityScope: 'session', sessionCredentials: { token: 'session-token', encryption: null },
      actionsSettingsProvider: createActionSettingsProvider({
        accountSettings: accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {},
          approvalWaivedSurfaces: { 'session.update.post': ['agent'] } } }),
      }),
    });
    try {
      await withMcpClient(runtime, async client => {
        const listing = await client.listTools();
        expect(listing.tools.map(tool => tool.name)).toContain('action_spec_search');
        expect(runtimeMachineReads).toBe(0);
        const read = async (name: string, args: Record<string, unknown>) => {
          const response = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
          const text = response.content.find(item => item.type === 'text');
          if (text?.type !== 'text') throw new Error('Missing MCP Action result');
          expect(response.isError, text.text).toBe(false);
          return JSON.parse(text.text);
        };
        const discovery = await read('action_spec_search', { query: 'session.update.post', limit: 10 });
        expect(discovery.actionSpecs).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'session.update.post' })]));
        const result = await read('action_execute', { actionId: 'session.update.post', input: { summary: 'Ready for review' } });
        expect(result).toEqual({ sessionId, localId: 'session-update-original', persisted: true });
        const firstActionMachineReads = runtimeMachineReads;
        expect(firstActionMachineReads).toBeGreaterThan(0);
        await read('action_execute', { actionId: 'session.update.post', input: { summary: 'Review done' } });
        expect(runtimeMachineReads).toBe(firstActionMachineReads);
        expect(committed).toEqual([{ type: 'worker-report', summary: 'Ready for review' }, { type: 'worker-report', summary: 'Review done' }]);
      });
    } finally {
      await daemon.close();
    }
  });

  it('posts the Restricted Session report using its bound detail read', async () => withTempDir('restricted-report-', async directory => {
    const sessionId = 'c111111111111111111111121';
    const token = 'guest-session-token';
    const proof = { 'x-session-detail-proof': 'signed-for-this-session' };
    const committed: unknown[] = [];
    const file = { kind: 'workspace_file', sessionId, path: 'report.md' } as const;
    await writeFile(join(directory, file.path), '# Finished result\n');
    vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({ kind: 'available', plugins: [], tools: [] });
    const home = fastify();
    home.get(`/v2/sessions/${sessionId}`, async (request, reply) => {
      if (request.headers.authorization !== `Bearer ${token}`
        || request.headers['x-session-detail-proof'] !== proof['x-session-detail-proof']) {
        return reply.code(401).send({ error: 'invalid_token' });
      }
      return { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'e2ee', dataEncryptionKey: null,
        manager: { sessionId: 'c111111111111111111111122' } }), accessKey: { machineEnvelope: null } };
    });
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: getTestServerBinding().serverUrl });
    const session = hostClient(sessionId, {
      getPermissionMode: () => 'read-only',
      getMetadataSnapshot: () => createTestMetadata({ path: directory, machineId: 'report-machine' }),
      getCurrentSessionLocation: () => ({ path: directory, machineId: 'report-machine' }),
      hasOwnerMetadataAuthority: () => false,
      readRestrictedSessionDetail: (signal?: AbortSignal) => fetchSessionById({
        token, sessionId, sessionDetailProof: proof, reason: 'session-action', signal,
      }),
      getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: { sessions: { enabled: true } }, capabilities: {} }) }),
      enqueueSessionEventCommitted: async event => {
        committed.push(event);
        return { persisted: true, delivered: true, localId: 'restricted-report' };
      },
    });
    const runtime = createHappierMcpServer(session, {
      authorityScope: 'session', sessionCredentials: { token, encryption: null },
      actionsSettingsProvider: createScopedRuntimeActionSettingsProvider(normalizeActionsSettingsV1({})),
    });
    try {
      const result = await runtime.executeTool({ toolName: 'action_execute', args: {
        actionId: SESSION_UPDATE_POST_ACTION_ID_V1, input: { summary: 'Finished the delegated task' },
      }, toolCallId: 'restricted-report' });
      expect(result, JSON.stringify(result)).toMatchObject({
        ok: true, result: { sessionId, localId: 'restricted-report', persisted: true },
      });
      expect(committed).toEqual([{ type: 'worker-report', summary: 'Finished the delegated task' }]);
      const reportWithFile = await runtime.executeTool({ toolName: 'action_execute', args: {
        actionId: SESSION_UPDATE_POST_ACTION_ID_V1,
        input: { summary: 'Finished the report with a file', deliverables: [file] },
      }, toolCallId: 'restricted-report-with-file' });
      expect(reportWithFile, JSON.stringify(reportWithFile)).toMatchObject({
        ok: true, result: { sessionId, persisted: true, filesNotKept: [{ path: file.path, code: 'not_authenticated' }] },
      });
      expect(committed[1]).toEqual({
        type: 'worker-report', summary: 'Finished the report with a file',
        deliverables: [{ ...file, notKept: { code: 'not_authenticated' } }],
      });
    } finally {
      restoreHttp();
      await runtime.mcp.close();
      await home.close();
    }
  }));

  it.each(['colleague', 'owner'] as const)('commits the workspace file returned for the %s through MCP', sender =>
    withCodexEngine(async engine => {
      const home = await createProtectedFirstInputHomeHarness({ artifactPublication: true });
      try {
        const input = 'Return the report in result.md';
        const stored = await home.createSession(input, {
          enqueueImmediately: false, enqueueViaAccountHttp: true, pairedTerminal: true,
          metadata: { path: engine.cwd },
        });
        try {
          const file = { kind: 'workspace_file', sessionId: stored.sessionId, path: 'result.md' } as const;
          await updateMachineRegistration(() => ({ machineId: stored.machineId, accountId: stored.accountId }));
          await writeFile(join(engine.cwd, file.path), '# Report\n');
          const inputId = await (sender === 'colleague' ? stored.enqueueSharedInput(input) : stored.enqueueOwnerInput(input));
          const conversation = await openSession(engine, null, undefined, undefined, stored);
          try {
            await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text)).toEqual([expect.stringContaining(input)]));
            const inputRow = (await stored.readTranscript()).find(row => row.localId === inputId);
            const actorAccountId = inputRow?.inputAdmissionReceipt?.actorAccountId;
            expect(actorAccountId).toEqual(expect.any(String));
            expect(actorAccountId === stored.accountId).toBe(sender === 'owner');
            expect(conversation.readActiveTurnAdmissionWitness()?.actionRequestAttributionV1?.requester?.accountId).toBe(actorAccountId);

            const runner = applyRunnerMcpSessionContext(stored.client, {
              getActiveTurnAdmissionWitness: conversation.readActiveTurnAdmissionWitness,
            });
            await withMcpClient(createHappierMcpServer(runner, {
              authorityScope: 'account', credentials: stored.credentials,
              actionsSettingsProvider: createActionSettingsProvider({
                accountSettings: accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {},
                  approvalWaivedSurfaces: { [SESSION_UPDATE_POST_ACTION_ID_V1]: ['agent'] } } }),
              }),
            }), async client => {
              const summary = 'Returned a report';
              const response = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute',
                arguments: { actionId: SESSION_UPDATE_POST_ACTION_ID_V1, input: { summary, deliverables: [file] } } }));
              const reply = response.content.find(item => item.type === 'text');
              if (!reply || reply.type !== 'text') throw new Error('Missing MCP Action result');
              expect(response.isError, reply.text).toBe(false);
              const result: unknown = JSON.parse(reply.text);
              expect(result).toMatchObject({ persisted: true, sessionId: stored.sessionId, localId: expect.any(String) });
              if (!result || typeof result !== 'object' || !('localId' in result)) throw new Error('Missing committed report id');
              const committed = (await stored.readTranscript()).filter(row => row.localId === result.localId);
              const createdIds = vi.mocked(axios.post).mock.calls
                .filter(([url]) => new URL(url).pathname === '/v1/artifacts')
                .map(([, body]) => body.id);
              const [artifactId] = createdIds;
              const deliverable = sender === 'colleague'
                ? { ...file, notKept: { code: 'permission_denied' } }
                : { kind: 'artifact', artifactId: expect.any(String), bodyVersion: 1, sourcePath: file.path };
              expect({ committed, createdIds }).toMatchObject({
                committed: [{ content: { t: 'plain', v: {
                  role: 'agent', content: { type: 'event', data: { type: 'worker-report', summary,
                    deliverables: [sender === 'owner' && artifactId ? { ...deliverable, artifactId } : deliverable] } },
                } } }],
                createdIds: sender === 'colleague' ? [] : [expect.any(String)],
              });
            });
          } finally {
            try {
              if (engine.vendor.prompts.length > 0) await engine.vendor.finishTurn();
            } finally {
              await conversation.dispose();
            }
          }
        } finally {
          await stored.close();
        }
      } finally {
        await home.close();
      }
    }), 120_000);

  it.each([
    { asks: 'nothing', actions: {}, waived: true, run: false, posts: true },
    { asks: 'nothing by default', actions: {}, waived: false, run: false, posts: true },
    { asks: 'the person first', actions: { 'session.update.post': { approvalRequiredSurfaces: ['agent'] } }, waived: false, run: false, posts: false },
    { asks: 'nobody, because it is blocked', actions: { 'session.update.post': { enabled: false } }, waived: true, run: false, posts: false },
    { asks: 'nothing, but a Run is calling', actions: {}, waived: true, run: true, posts: false },
  ])('a Read only Session posting its own update asks $asks', async ({ actions, waived, run, posts }) => {
    const sessionId = 'c111111111111111111111120';
    vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({ kind: 'available', plugins: [], tools: [] });
    const metadata = createTestMetadata({ permissionMode: 'read-only' });
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => metadata });
    const committed: unknown[] = [];
    const session = hostClient(sessionId, {
      getPermissionMode: () => 'read-only',
      getMetadataSnapshot: () => metadata,
      getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: { sessions: { enabled: true } }, capabilities: {} }) }),
      // A Run that has just ended has no caller left to name; it is still no Session.
      ...(run ? { getAgentStartRunCaller: () => null } : {}),
      enqueueSessionEventCommitted: async event => {
        committed.push(event);
        return { persisted: true, delivered: true, localId: 'own-update' };
      },
    });
    const runtime = createHappierMcpServer(session, {
      authorityScope: 'session', sessionCredentials: { token: 'session-token', encryption: null },
      actionsSettingsProvider: createActionSettingsProvider({
        accountSettings: accountSettingsParse({ actionsSettingsV1: { v: 1, actions,
          ...(waived ? { approvalWaivedSurfaces: { 'session.update.post': ['agent'] } } : {}) } }),
      }),
    });
    try {
      await withMcpClient(runtime, async client => {
        const post = async (input: Record<string, unknown>) => CallToolResultSchema.parse(await client.callTool({
          name: 'action_execute', arguments: { actionId: 'session.update.post', input } }));
        const answer = JSON.stringify(await post({ summary: 'Done' }));
        expect(committed).toEqual(posts ? [{ type: 'worker-report', summary: 'Done' }] : []);
        expect(answer.includes('permission_exceeds_ceiling'), answer).toBe(run);
        expect(answer.includes('approval'), answer).toBe('session.update.post' in actions && !waived);
        await post({ summary: 'Elsewhere', sessionId: 'other-session' });
        expect(committed).toHaveLength(posts ? 1 : 0);
      });
    } finally {
      await daemon.close();
    }
  });

  it.each(['plain', 'e2ee'] as const)('reads the requester Session once per admitted catalog search (%s)', async (mode) => {
    const sessionId = 'c444444444444444444444444';
    const controller = new AbortController();
    let memoryEnabled = true;
    let recipient = false;
    let cancelDuringRead = false;
    const daemon = await installAccountCatalogDaemonTransport({
      sessionId, mode, isRecipient: () => recipient,
      readMetadata: () => {
        if (cancelDuringRead) controller.abort();
        return { ...createTestMetadata(), work: { memoryEnabled } };
      },
    });
    const execute = createProductionSessionDaemonExecutor(daemon.credentials, () => daemon.executor, mode);
    const search = (requestId: string) => execute({
      kind: 'action.execute', actionId: 'action.spec.search', requestId, input: { query: 'memory', limit: 100 },
      witness: { ...catalogHostTurn.getActiveTurnPermissionWitness(), inputId: 'catalog-input', userMessageSeq: 1,
        userMessageSeqs: [1], workDepth: 0, callerPermissionMode: 'yolo',
        agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } },
    }, { sessionId, isCurrent: async () => true, signal: controller.signal });
    try {
      for (const enabled of [true, false]) {
        memoryEnabled = enabled;
        const result = await search('catalog-' + enabled);
        if (!result.ok) throw new Error(result.errorCode);
        const { actionSpecs } = z.object({ actionSpecs: z.array(z.object({ id: z.string() })) }).parse(result.result);
        expect(actionSpecs.some(spec => spec.id === 'memory.remember')).toBe(enabled);
      }
      const admittedReads = daemon.getSessionReads();
      recipient = true;
      await expect(search('catalog-recipient')).resolves.toMatchObject({
        ok: false, errorCode: 'target_unavailable', details: { reason: 'session_not_owner' },
      });
      recipient = false;
      cancelDuringRead = true;
      await expect(search('catalog-cancelled')).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
      expect(admittedReads).toBe(2);
    } finally { await daemon.close(); }
  });

  it.each(['plain', 'e2ee'] as const)('uses live Session memory choice for direct tools, discovery and generic write admission (%s)', async (mode) => {
    let memoryEnabled = true;
    const actionsSettingsV1 = { v: 1, actions: {
      'memory.remember': { toolExposureModes: { agent: 'direct' } },
      'memory.update': { toolExposureModes: { agent: 'direct' } },
      'memory.forget': { toolExposureModes: { agent: 'direct' } },
    } };
    const sessionId = 'c222222222222222222222222';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, mode,
      readMetadata: () => ({ ...createTestMetadata(), work: { memoryEnabled } }),
    });
    const client = {
      sessionId,
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
      updateMetadata() {},
      getMetadataSnapshot: () => ({ ...createTestMetadata(), work: { memoryEnabled } }),
      ...catalogHostTurn,
    };
    const runtime = createHappierMcpServer(client, { accountSettings: accountSettingsParse({ actionsSettingsV1 }) });
    const execute = (toolName: string, args: unknown) => runtime.executeTool({ toolName, args });
    try {
      expect(runtime.toolNames).toEqual(expect.arrayContaining(['memory_remember', 'memory_update', 'memory_forget']));
      await expect(execute('action_spec_get', { id: 'memory.remember' })).resolves.toEqual(expect.objectContaining({
        ok: true, result: expect.objectContaining({ actionSpec: expect.objectContaining({ id: 'memory.remember' }) }),
      }));
      memoryEnabled = false;
      for (const id of ['memory.remember', 'memory.update', 'memory.forget'] as const) {
        await expect(execute('action_spec_get', { id })).resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
        await expect(execute('action_execute', { actionId: id, input: {} })).resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
        await expect(execute(id.replace('.', '_'), {})).resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
      }
      const search = await execute('action_spec_search', { query: 'memory', limit: 100 });
      expect(search).toEqual(expect.objectContaining({ ok: true }));
      if (search.ok) {
        const result = z.object({ actionSpecs: z.array(z.object({ id: z.string() })) }).parse(search.result);
        const ids = result.actionSpecs.map((spec) => spec.id);
        for (const id of ['memory.remember', 'memory.update', 'memory.forget']) expect(ids).not.toContain(id);
      }
      const refreshed = createHappierMcpServer(client, { accountSettings: accountSettingsParse({ actionsSettingsV1 }) });
      try {
        for (const name of ['memory_remember', 'memory_update', 'memory_forget']) expect(refreshed.toolNames).not.toContain(name);
        expect(refreshed.toolNames).toContain('change_title');
      } finally { await refreshed.mcp.close(); }
      memoryEnabled = true;
      await expect(execute('action_spec_get', { id: 'memory.remember' })).resolves.toMatchObject({
        ok: true, result: { actionSpec: { id: 'memory.remember' } },
      });
    } finally { await runtime.mcp.close(); await daemon.close(); }
  });

  it('refuses catalog disclosure when bound Session metadata is unavailable without restricting unbound Account discovery', async () => {
    const sessionId = 'c333333333333333333333333';
    const daemon = await installAccountCatalogDaemonTransport({ sessionId, readMetadata: () => null });
    try {
      await expect(daemon.executor.execute('action.spec.get', { id: 'memory.remember' }, { surface: 'mcp' }))
        .resolves.toEqual(expect.objectContaining({ ok: true }));
      expect(daemon.getSessionReads()).toBe(0);
      for (const actionId of ['action.spec.get', 'action.spec.search'] as const) {
        await expect(daemon.executor.execute(actionId, actionId === 'action.spec.get' ? { id: 'memory.remember' } : { query: 'memory' },
          { surface: 'agent', defaultSessionId: sessionId, actionCaller: { kind: 'host' } }))
          .resolves.toEqual(expect.objectContaining({ ok: false, errorCode: 'target_unavailable' }));
      }
    } finally { await daemon.close(); }
  });

  it('refuses native memory windows on credentialless Session-bound MCP before transport', async () => {
    const manager = new RpcHandlerManager({ scopePrefix: 'bound-session', encryptionMode: 'plain' });
    const requests: unknown[] = [];
    manager.registerHandler(RPC_METHODS.DAEMON_MEMORY_GET_WINDOW, async request => {
      requests.push(request);
      return { v: 1, snippets: [], citations: [], externalSnippets: [] };
    });
    const runtime = createHappierMcpServer({ sessionId: 'bound-session', rpcHandlerManager: manager,
      updateMetadata() {}, getServerBinding: getTestServerBinding,
      ...catalogHostTurn,
      getMetadataSnapshot: () => createTestMetadata(),
      getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: '/repo' }),
    }, { credentials: null, accountSettings: accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {
      'memory.get_window': { toolExposureModes: { agent: 'direct' } },
    } } }) });
    try {
      expect(await runtime.executeTool({ toolName: 'memory_get_window', args: {
        machineId: 'machine-1', source: { type: 'external_transcript', agentId: 'pi', sourceKey: 'local', nativeSessionId: 'native' },
        sourceItemId: 'message',
      } })).toMatchObject({ ok: false, errorCode: 'not_authenticated' });
      expect(requests).toEqual([]);
    } finally { await runtime.mcp.close(); }
  });

  it.each(['mixed-corpus', 'documents-only', 'project'] as const)('keeps credentialless %s searches within the MCP-bound Session', async (selection) => {
    const manager = new RpcHandlerManager({ scopePrefix: 'bound-session', encryptionMode: 'plain' });
    const queries: unknown[] = [];
    manager.registerHandler(RPC_METHODS.DAEMON_MEMORY_SEARCH, async (query: unknown) => {
      queries.push(query);
      return { v: 1, ok: true, documents: { state: 'ready' }, hits: [
        { sessionId: 'bound-session', seqFrom: 1, seqTo: 1, createdAtFromMs: 1, createdAtToMs: 1, summary: 'readable', score: 1 },
        { sessionId: 'foreign-session', seqFrom: 1, seqTo: 1, createdAtFromMs: 1, createdAtToMs: 1, summary: 'private transcript', score: 1 },
        { type: 'artifact', ref: { kind: 'doc', serverId: 'test-home', artifactId: 'doc-1' },
          revision: { headerVersion: 1, bodyVersion: 1 }, location: 'document', summary: 'private document', score: 1 },
      ] };
    });
    const runtime = createHappierMcpServer({
      sessionId: 'bound-session', rpcHandlerManager: manager, updateMetadata() {},
      getServerBinding: getTestServerBinding,
      ...catalogHostTurn,
      getMetadataSnapshot: () => createTestMetadata(),
      getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: '/repo' }),
    }, { credentials: null, accountSettings: accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {
      'memory.search': { toolExposureModes: { agent: 'direct' } },
    } } }) });
    try {
      const result = await runtime.executeTool({ toolName: 'memory_search', args: {
        query: { v: 1, query: 'private', scope: selection === 'project'
          ? { type: 'project', projectRef: { serverId: 'test-home', projectKey: 'payments' } } : { type: 'global' }, mode: 'deep',
          corpora: selection === 'mixed-corpus' ? ['sessions', 'documents'] : ['documents'] },
      } });
      if (selection === 'project') {
        expect(result).toMatchObject({ ok: false, errorCode: 'memory_project_scope_unsupported' });
      } else expect(result).toEqual({ ok: true, result: {
        v: 1, ok: true, hits: selection === 'mixed-corpus' ? [{ sessionId: 'bound-session', seqFrom: 1, seqTo: 1,
          createdAtFromMs: 1, createdAtToMs: 1, summary: 'readable', score: 1 }] : [], documents: { state: 'unavailable' },
      } });
      expect(queries).toHaveLength(selection === 'mixed-corpus' ? 1 : 0);
      expect(JSON.stringify(result)).not.toContain('private transcript');
      expect(JSON.stringify(result)).not.toContain('private document');
    } finally { await runtime.mcp.close(); }
  });

  it('returns the daemon authority refusal for an advertised Account Action from a session-scoped runtime', async () => {
    delete process.env.HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE;
    const sessionId = 'session-account-authority';
    const runtime = createHappierMcpServer({
      sessionId,
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
      updateMetadata() {},
      getServerBinding: getTestServerBinding,
      getServerFeaturesSnapshot: () => ({
        status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }),
      }),
      getActiveTurnPermissionWitness: () => ({
        turnId: 'turn-account', inputId: 'input-account', userMessageSeq: 1, userMessageSeqs: [1],
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      }),
    }, {
      authorityScope: 'session',
      sessionCredentials: { token: 'restricted-session-token', encryption: null },
    });
    const result = await runtime.executeTool({ toolName: 'action_execute', args: {
      actionId: 'notifications.notify_me', input: { message: 'Session notification' },
    } });
    expect(JSON.stringify(result)).toContain('target_unavailable');
    expect(JSON.stringify(result)).not.toContain('action_disabled');
    expect(JSON.stringify(result)).not.toContain('content_unavailable');
  });

  it.each([
    ['plain', false, 1, 2], ['e2ee', false, 1, 2], ['plain', true, 1, 2], ['e2ee', true, 1, 2],
    ['plain', false, 3, 0],
  ] as const)('admits a %s cross-session send from the real MCP host (background run: %s; starter depth: %s; turn depth: %s)', async (mode, backgroundRun, starterDepth, turnDepth) => {
    // Daemon IPC is a genuine external boundary: the daemon contributes no plugin tools here.
    vi.spyOn(daemonControlClient, 'readDaemonPluginCatalog').mockResolvedValue({ kind: 'available', plugins: [], tools: [] });
    const origin = 'http://cross-session-home.test';
    const app = fastify();
    const restore = installAxiosFastifyAdapter({ app, origin });
    const secret = new Uint8Array(32).fill(17);
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'cross-session-account' })).toString('base64url')}.fixture`,
      encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret } };
    const rawSettings = { workDepthLimit: 4 };
    const accountSettingsSnapshot: NonNullable<Parameters<typeof setActiveAccountSettingsSnapshot>[0]> = {
      source: 'network', settings: accountSettingsParse(rawSettings), rawSettings,
      settingsVersion: 1, loadedAtMs: Date.now(), settingsSecretsReadKeys: [],
      scopeKey: runWithServerHttpBaseUrl(origin, () => resolveAccountSettingsScopeKey(credentials)),
      promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] },
    };
    setActiveAccountSettingsSnapshot(accountSettingsSnapshot);
    const sourceId = 'source-session-a';
    const targetId = 'target-session-b';
    const targetMetadata = {
      sessionCreationCorrespondenceV1: SessionCreationCorrespondenceV1Schema.parse({
        v: 1,
        sessionCreationTag: deriveSessionCreationTagV1({
          callerCreationNamespace: 'mcp-host-admission-test', creationKey: targetId,
        }),
        recipe: {
          execution: { machineId: 'target-machine', directory: { kind: 'path', path: '/repo' } },
          organization: { folderId: null, tagIds: [] },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
          modelSelection: null, profileId: null, requestedPermissionMode: null,
          agentModeId: null, configuration: null, connectedServices: null,
          capabilitySelection: null, transcriptStorage: null, terminal: null,
          agentSessionStartupInstructionsMarkerV1: null, checkout: null,
        },
      }),
    };
    const admitted: Parameters<NonNullable<import('@/api/session/sessionClient').ApiSessionClientOptions['machineAdmissionTransport']>>[0][] = [];
    const features = { status: 'ready' as const, provenance: 'authenticated' as const, features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) };
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode }));
    app.get('/v1/account/settings', async () => ({ settings: rawSettings, settingsVersion: 1 }));
    app.get<{ Params: { sessionId: string } }>('/v2/sessions/:sessionId', async request => {
      const id = request.params.sessionId;
      const metadata = id === targetId ? targetMetadata : createTestMetadata();
      expect([sourceId, targetId]).toContain(id);
      return { session: createSessionRecordFixture({ id, active: true, encryptionMode: mode,
        metadata: mode === 'plain' ? JSON.stringify(metadata) : encodeBase64(encrypt(secret, 'legacy', metadata)),
      }) };
    });
    app.get('/v1/projects', async () => ({ projects: [] }));
    app.get(ACP_CATALOG_ROWS_ROUTE_V1, async () => ({ status: 'absent' }));
    const readRoleSources = createRoleSourceReader({});
    const sessionRoles = createSessionRoleContext({ readMetadata: () => createTestMetadata(), readRoleSources,
      readOrganization: async () => ({}),
      readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }),
    });
    // Like ApiSessionClient, this carrier owns the transport on its prototype.
    // Only HTTP and authenticated Machine admission are substituted boundaries.
    class SessionCarrier {
      sessionId = sourceId;
      rpcHandlerManager = new RpcHandlerManager({ scopePrefix: this.sessionId, encryptionMode: 'plain' });
      updateMetadata() {}
      async enqueueSessionEventCommitted() { return { persisted: true, delivered: true }; }
      getServerBinding() { return { serverId: 'cross-session-home', serverUrl: origin }; }
      getServerFeaturesSnapshot() { return features; }
      getMetadataSnapshot() { return createTestMetadata(); }
      getPermissionMode() { return 'yolo' as const; }
      getWorkDepth() { return starterDepth; }
      getHostTurnWorkDepth(turnId: string) { return turnId === 'source-turn-a' ? turnDepth : undefined; }
      getBackendTarget() { return { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } as const; }
      getSessionRoleContext() { return sessionRoles; }
      readRoleSources() { return readRoleSources(); }
      getCurrentSessionLocation() { return { machineId: 'source-machine', path: '/repo' }; }
      getActiveTurnPermissionWitness() { return { turnId: 'source-turn-a', causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const } }; }
      getMachineAdmissionTransport() {
        return async (request: typeof admitted[number]) => {
          admitted.push(request);
          return { status: 'accepted' as const, localId: request.localId };
        };
      }
    }
    const source = new SessionCarrier();
    let stop: (() => void) | undefined;
    const client = new Client({ name: 'cross-session-test', version: '1' }, { capabilities: {} });
    // The real daemon has one active Home. Session reads resolve that process
    // endpoint; the fixture must initialize it as well as the Session binding.
    const releaseHome = publishServerHttpRuntimeOrigin(origin, 'https');
    try {
      const runtime = backgroundRun ? null : createHappierMcpServer(source, { credentials });
      if (backgroundRun) {
        const signal = new AbortController().signal;
        const readRunWitness = (): import('@/plugins/runtime/invocation/services/types').AgentInvocationTurnAdmissionWitness => ({
          inputId: 'run-input', turnId: 'run-turn', userMessageSeq: 1, userMessageSeqs: [1],
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
        });
        const binding = await resolveRunnerMcpServers({
          session: source, credentials, accountSettings: accountSettingsSnapshot.settings,
          machineId: 'source-machine', directory: '/repo', resolvedMcpServers: {},
          // The Session host decides whose MCP servers may start here, and which Account the Run reads with.
          readExecutionSource: async () => ({ kind: 'local_user' }),
          executionRun: {
            managedMcp: { kind: 'requester', operationContext: createInvocationSavedSecretOperationContextV1({ credentials,
              snapshot: accountSettingsSnapshot, serverHttpBaseUrl: origin, isCurrent: async () => !signal.aborted }) },
            runId: 'background-run-a', workDepth: 4, cwd: '/repo', signal, isCurrent: () => true,
            readActiveTurnAdmissionWitness: readRunWitness,
            // Provider/runtime boundary: the Run owns its live occurrence and turn.
            readCurrentRunOccurrence: () => ({
              runId: 'background-run-a', sidechainId: 'run-sidechain', occurrenceId: 'run-occurrence',
              runtimeLifetimeSignal: signal, isCurrent: () => true, readActiveTurnAdmissionWitness: readRunWitness,
              readAppliedChildSelection: () => ({ status: 'applied', backendTarget: source.getBackendTarget(),
                modelId: 'fixture-model', connectedServices: null }),
              readStartLimits: () => ({}),
            }),
          },
        });
        stop = binding.happierMcpServer.stop;
        await client.connect(sessionMcpTestTransport(binding.happierMcpServer));
      }
      const args = { actionId: 'session.message.send', input: { sessionId: targetId, message: 'Hello from A', localId: 'u1-send' } };
      const result = runtime
        ? await runtime.executeTool({ toolName: 'action_execute', args })
        : await client.callTool({ name: 'action_execute', arguments: args });
      expect(JSON.stringify(result)).toContain('accepted');
      expect(admitted).toHaveLength(1);
      const request = admitted[0];
      if (!request || !('content' in request)) throw new Error('Expected Pending enqueue');
      expect(request.targetMachineId).toBe('target-machine');
      const content = request.content.t === 'plain' ? request.content.v : decrypt(secret, 'legacy', Uint8Array.from(Buffer.from(request.content.c, 'base64')));
      // Protected admission facts travel inside the sealed record, not as a
      // caller-controlled field on the Machine transport envelope.
      const record = z.object({ meta: z.object({ happierInputRequestV1: SessionInputRequestSchema }) }).parse(content);
      expect(record.meta.happierInputRequestV1.sourceSession).toMatchObject({
        sourceSessionId: source.sessionId, sourceTurnId: backgroundRun ? 'run-turn' : 'source-turn-a',
      });
      expect(content).toMatchObject({
        content: { type: 'text', text: 'Hello from A' },
        meta: { happierProvenanceV1: {
          v: 1, kind: 'happierSession', sourceSessionId: source.sessionId, via: 'mcp',
          callerDepth: backgroundRun ? 4 : Math.max(starterDepth, turnDepth),
        } },
      });
      if (backgroundRun) {
        const start = await client.callTool({ name: 'action_execute', arguments: { actionId: 'execution.run.start', input: {
          sessionId: source.sessionId, intent: 'review', backendTarget: source.getBackendTarget(), instructions: 'Review the change',
          permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        } } });
        // Parent depth is 1, but this Run is at the limit (4): the real MCP ->
        // Action -> admission path must not start a child at the parent's depth.
        expect(JSON.stringify(start)).toContain('work_depth_exceeded');
      }
    } finally {
      await client.close();
      stop?.();
      releaseHome();
      restore();
      await app.close();
    }
  });

});

describe('createHappierMcpServer', () => {
  // These existing fixtures replace imported collaborators with per-case mocks.
  // Keep their module isolation; unmocking alone cannot change cached imports.
  beforeEach(() => {
    vi.resetModules();
    resetEnvironment();
  });
  afterEach(unmockCaseModules);

  async function requestActionFromHarness(runtime: ReturnType<typeof createHappierMcpServer>) {
    try {
      await expect(runtime.executeTool({ toolName: 'action_spec_get', args: { id: 'settings.get' } }))
        .resolves.toMatchObject({ ok: true });
    } finally {
      await runtime.mcp.close();
    }
  }

  it('wires Account-server, Pool, and Follow owners into the authenticated in-session Agent host', async () => {
    const captured: { params?: Record<string, unknown>; overrides?: Record<string, unknown> } = {};
    const accountInputs: Array<Record<string, unknown>> = [];
    const followInputs: Array<Record<string, unknown>> = [];
    const machinePoolAction = vi.fn();
    const homeDomainAction = vi.fn();
    const sessionFollowGet = vi.fn();
    const resolveServerFeaturesSnapshot = vi.fn(() => ({
      status: 'ready' as const,
      provenance: 'authenticated' as const,
      features: {
        features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_stable-home-identity' } },
      },
    }));

    vi.doMock('@/api/accountServerActionDeps', () => ({
      createAccountServerActionDeps: (input: Record<string, unknown>) => {
        accountInputs.push(input);
        return { machinePoolAction, homeDomainAction };
      },
    }));
    vi.doMock('@/api/sessionFollowActionDeps', () => ({
      createSessionFollowActionDeps: (input: Record<string, unknown>) => {
        followInputs.push(input);
        return { sessionFollowGet };
      },
    }));
    vi.doMock('@/session/actions/createCliActionExecutorHarness', () => ({
      createCliActionExecutorHarness: (params: Record<string, unknown>, overrides: Record<string, unknown>) => {
        captured.params = params;
        captured.overrides = overrides;
        return { executor: { execute: vi.fn(async () => ({ ok: true, result: { ok: true } })) } };
      },
    }));

    const { createHappierMcpServer } = await import('@/mcp/createHappierMcpServer');
    const credentials = { token: 'agent-account-token', encryption: null } as const;
    await requestActionFromHarness(createHappierMcpServer({
      sessionId: 'sess_account_actions_1',
      ...catalogHostTurn,
      rpcHandlerManager: { invokeLocal: async () => ({}) },
      updateMetadata: () => {},
      getServerBinding: () => ({
        serverId: 'session-home-b',
        serverUrl: 'https://session-home-b.example.test',
      }),
      getServerFeaturesSnapshot: resolveServerFeaturesSnapshot,
    } as any, { credentials }));

    expect(accountInputs).toHaveLength(1);
    expect(followInputs).toHaveLength(1);
    expect(accountInputs[0]).toMatchObject({ token: credentials.token, credentials });
    expect(accountInputs[0]).toMatchObject({
      serverId: 'session-home-b',
      serverHttpBaseUrl: 'https://session-home-b.example.test',
    });
    expect((accountInputs[0]?.resolveServerFeaturesSnapshot as (() => unknown))()).toEqual(
      resolveServerFeaturesSnapshot.mock.results[0]?.value,
    );
    expect(followInputs[0]).toMatchObject({
      token: credentials.token,
      prepareSourceKeyAfterSet: expect.any(Function),
    });
    expect(accountInputs[0]?.serverId).toEqual(followInputs[0]?.serverId);
    expect(accountInputs[0]?.serverHttpBaseUrl).toEqual(followInputs[0]?.serverHttpBaseUrl);
    expect(captured.params).toMatchObject({ serverIdentityId: 'srv_stable-home-identity' });
    expect(captured.params?.resolveServerFeaturesSnapshot).toBeTypeOf('function');
    expect(accountInputs[0]).toMatchObject({ serverIdentityId: 'srv_stable-home-identity' });
    expect(followInputs[0]).toMatchObject({ serverIdentityId: 'srv_stable-home-identity' });
    expect(captured.overrides).toMatchObject({
      machinePoolAction,
      homeDomainAction,
      sessionFollowGet,
    });
  });

  it('keeps restricted runtime credentials Session-scoped while advertising daemon-owned Account Actions', async () => {
    const captured: { params?: Record<string, unknown>; overrides?: Record<string, unknown>; enabled?: (id: string) => boolean } = {};
    const accountOwner = vi.fn(() => ({}));
    const followOwner = vi.fn(() => ({}));
    const sessionList = vi.fn();
    vi.doMock('@/api/accountServerActionDeps', () => ({ createAccountServerActionDeps: accountOwner }));
    vi.doMock('@/api/sessionFollowActionDeps', () => ({ createSessionFollowActionDeps: followOwner }));
    vi.doMock('@/session/actions/createCliActionExecutorHarness', () => ({
      createCliActionExecutorHarness: (params: Record<string, unknown>, overrides: Record<string, unknown>) => {
        captured.params = params;
        captured.overrides = overrides;
        return { executor: { execute: vi.fn(async () => ({ ok: true, result: {} })) } };
      },
    }));
    vi.doMock('@/mcp/server/registerHappierMcpBuiltInTools', () => ({
      registerHappierMcpBuiltInTools: (_server: unknown, params: { deps: { isActionEnabled: (id: string) => boolean } }) => {
        captured.enabled = params.deps.isActionEnabled;
        return { toolNames: [] };
      },
    }));

    const { createHappierMcpServer } = await import('@/mcp/createHappierMcpServer');
    const sessionCredentials = { token: 'restricted-session-token', encryption: null } as const;
    await requestActionFromHarness(createHappierMcpServer({
      sessionId: 'restricted-session',
      ...catalogHostTurn,
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: { invokeLocal: async () => ({}) },
      updateMetadata: () => {},
    } as any, {
      sessionCredentials,
      credentials: null,
      authorityScope: 'session',
      sessionList,
    }));

    expect(accountOwner).not.toHaveBeenCalled();
    expect(followOwner).not.toHaveBeenCalled();
    expect(captured.params).toMatchObject({ token: sessionCredentials.token });
    expect(captured.params).not.toHaveProperty('credentials');
    expect(captured.overrides?.sessionList).toBe(sessionList);
    expect(captured.enabled?.('session.title.set')).toBe(true);
    // Tool visibility is shared policy, while the daemon capability owns
    // Account authorization (the real refusal is exercised above).
    expect(captured.enabled?.('account.apiTokens.list')).toBe(true);
    expect(captured.enabled?.('machines.list')).toBe(true);
  });

  it('opens a Session-scoped runtime\'s own E2EE Board with its Session material and no Account credentials', async () => {
    const { default: fastify } = await import('fastify');
    const { installAxiosFastifyAdapter } = await import('@/testkit/http/axiosAdapter');
    const { FeaturesResponseSchema, projectSessionAccessCapabilitiesV1 } = await import('@happier-dev/protocol');
    const { sealSessionStoredContent } = await import('@/session/transport/encryption/sessionStoredContentCodec');
    const { createHappierMcpServer } = await import('@/mcp/createHappierMcpServer');

    // The only boundary replaced is the Home's HTTP transport.
    const app = fastify();
    const restore = installAxiosFastifyAdapter({ app, origin: 'http://runner-home.test' });
    const sessionKey = new Uint8Array(32).fill(41);
    const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' as const } };
    const rawSession = (id: string) => ({
      id, seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
      encryptionMode: 'e2ee', metadata: 'opaque', metadataVersion: 1, dataEncryptionKey: null,
      agentState: null, agentStateVersion: 0,
      effectiveAccess: {
        v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }),
      },
      responsibleAccountId: null, responsibleAccount: null,
    });
    const layout = { v: 1, tabs: [{ id: 'overview', title: 'Overview', items: [] }] };
    app.get('/v2/sessions/:sessionId', async (request) => ({
      session: rawSession((request.params as { sessionId: string }).sessionId),
    }));
    app.get('/v2/sessions/:sessionId/system-records/record', async () => ({
      record: {
        id: 'layout.v1:layout',
        address: { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' },
        content: sealSessionStoredContent({ ...crypto, payload: layout }),
        revision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
        createdAt: '2026-09-23T00:00:00.000Z',
        updatedAt: '2026-09-23T00:00:00.000Z',
      },
    }));
    app.get('/v2/sessions/:sessionId/system-records', async () => ({ records: [], nextCursor: null, hasNext: false }));

    const runtime = createHappierMcpServer({
      sessionId: 'runner-session',
      getServerBinding: () => ({ serverId: 'runner-home', serverUrl: 'http://runner-home.test' }),
      ...catalogHostTurn,
      rpcHandlerManager: { invokeLocal: async () => ({}) },
      updateMetadata: () => {},
      // The live Session client already holds this Session's key.
      getStoredContentEncryptionContext: () => crypto,
      getMetadataSnapshot: () => createTestMetadata(),
      getServerFeaturesSnapshot: () => ({
        status: 'ready' as const,
        provenance: 'authenticated' as const,
        features: FeaturesResponseSchema.parse({
          features: {
            // Conversations depend on Session sharing.
            sessions: { enabled: true, board: { enabled: true }, conversations: { enabled: true } },
            sharing: { session: { enabled: true } },
          },
          capabilities: {},
        }),
      }),
    } as any, {
      sessionCredentials: { token: 'runner-session-token', encryption: null },
      credentials: null,
      authorityScope: 'session',
    });

    try {
      const board = await runtime.executeTool({ toolName: 'action_execute', args: { actionId: 'session.board.get', input: {} } });
      expect(JSON.stringify(board)).toContain('"title":"Overview"');
      expect(JSON.stringify(board)).not.toContain('not_authenticated');

      // The material answers only for the bound Session: another E2EE Session
      // stays closed instead of borrowing it or degrading to Plain.
      const foreign = await runtime.executeTool({
        toolName: 'action_execute',
        args: { actionId: 'session.board.get', input: { sessionId: 'other-session' } },
      });
      expect(foreign).toMatchObject({ ok: false });
      expect(JSON.stringify(foreign)).not.toContain('"title":"Overview"');
    } finally {
      restore();
      await app.close();
    }
  });

  it('returns toolNames aligned with current MCP action settings', async () => {
    const accountSettings = accountSettingsParse({ actionsSettingsV1: {
      v: 1,
      actions: {
        'review.start': { enabled: true, disabledSurfaces: ['agent'], disabledPlacements: [] },
      },
    } });

    const { createHappierMcpServer } = await import('@/mcp/createHappierMcpServer');

    const fakeClient = {
      sessionId: 'sess_mcp_tool_names_1',
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: { invokeLocal: async () => ({}) },
      updateMetadata: () => {},
    } as any;

    const { toolNames } = createHappierMcpServer(fakeClient, { accountSettings });
    expect(toolNames).not.toContain('review_start');
    expect(toolNames).not.toContain('subagents_plan_start');
    expect(toolNames).toContain('action_spec_search');
  });

  it('advertises server-backed Session Actions only when the exact Home enables them and the runtime is authenticated', async () => {
    const capturedEnablement: Array<(id: string) => boolean> = [];

    vi.doMock('@/mcp/server/registerHappierMcpBuiltInTools', () => ({
      registerHappierMcpBuiltInTools: (_server: unknown, params: { deps: { isActionEnabled: (id: string) => boolean } }) => {
        capturedEnablement.push(params.deps.isActionEnabled);
        return { toolNames: [] };
      },
    }));

    const { FeaturesResponseSchema } = await import('@happier-dev/protocol');
    const { createHappierMcpServer } = await import('@/mcp/createHappierMcpServer');
    const credentials = { token: 'agent-account-token', encryption: null } as const;
    const createClient = (boardEnabled: boolean, conversationsEnabled: boolean) => ({
      sessionId: `sess_server_backed_action_availability_${boardEnabled}_${conversationsEnabled}`,
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: { invokeLocal: async () => ({}) },
      updateMetadata: () => {},
      getServerFeaturesSnapshot: () => ({
        status: 'ready' as const,
        provenance: 'authenticated' as const,
        features: FeaturesResponseSchema.parse({
          features: {
            sessions: {
              enabled: true,
              board: { enabled: boardEnabled },
              conversations: { enabled: conversationsEnabled },
            },
            sharing: { enabled: true, session: { enabled: true } },
          },
          capabilities: {},
        }),
      }),
    });

    createHappierMcpServer(createClient(false, false) as any, { credentials });
    createHappierMcpServer(createClient(true, true) as any, { credentials });
    createHappierMcpServer(createClient(true, true) as any, { credentials: null });

    expect(capturedEnablement).toHaveLength(3);
    expect(capturedEnablement[0]?.('session.board.layout.update')).toBe(false);
    expect(capturedEnablement[1]?.('session.board.layout.update')).toBe(true);
    expect(capturedEnablement[2]?.('session.board.layout.update')).toBe(false);
    expect(capturedEnablement[0]?.('discussion.list')).toBe(false);
    expect(capturedEnablement[1]?.('discussion.list')).toBe(true);
    expect(capturedEnablement[2]?.('discussion.list')).toBe(false);
    expect(capturedEnablement[0]?.('session.list')).toBe(true);
  });

  it('uses account action settings for the in-session MCP tool registry when provided', async () => {
    process.env.HAPPIER_ACTIONS_SETTINGS_V1 = JSON.stringify({
      v: 1,
      actions: {
        'session.list': { enabled: true, disabledSurfaces: ['agent'], disabledPlacements: [] },
      },
    });

    const { createHappierMcpServer } = await import('@/mcp/createHappierMcpServer');

    const fakeClient = {
      sessionId: 'sess_mcp_tool_names_account_settings_1',
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: { invokeLocal: async () => ({}) },
      updateMetadata: () => {},
    } as any;

    const { toolNames } = createHappierMcpServer(fakeClient, {
      sessionCredentials: { token: 'reviewed-session-policy', encryption: null },
      accountSettings: {
        actionsSettingsV1: {
          v: 1,
          actions: {
            'session.list': {
              disabledSurfaces: [],
              toolExposureModes: {
                agent: 'direct',
              },
            },
          },
        },
      },
    } as any);

    expect(toolNames).toContain('session_list');
  });

  it.each(['read-only', 'plan'] as const)('enforces the %s Session MCP ceiling before account Action settings and admits reads and later writes', async permissionMode => {
    let settings = accountSettingsParse({});
    let mode: import('@/api/types').PermissionMode = permissionMode;
    await withTitleHost('c111111111111111111111112', () => settings, async fixture => withMcpClient(fixture.runtime, async client => {
      const wrapped = { name: 'action_execute', arguments: { actionId: 'session.title.set', input: { title: 'Denied' } } };
      for (const request of [wrapped, { name: 'change_title', arguments: { title: 'Denied' } }]) {
        const reply = CallToolResultSchema.parse(await client.callTool(request));
        const content = reply.content[0];
        expect(reply.isError).toBe(true);
        expect(content.type === 'text' ? JSON.parse(content.text) : null).toMatchObject({
          errorCode: 'permission_exceeds_ceiling', error: expect.stringContaining(permissionMode),
        });
      }
      expect(fixture.persistedWrites()).toBe(0);
      expect(fixture.localWrites()).toBe(0);
      const read = CallToolResultSchema.parse(await client.callTool({ name: 'action_spec_get', arguments: { id: 'session.title.set' } }));
      expect(read.isError, JSON.stringify(read)).not.toBe(true);
      mode = 'default';

      settings = accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {
        'session.title.set': { enabled: false },
      } } });
      const denied = CallToolResultSchema.parse(await client.callTool({ name: 'change_title', arguments: { title: 'Denied' } }));
      expect(denied.isError).toBe(true);
      expect(JSON.stringify(denied)).toContain('action_disabled');
      expect(fixture.persistedWrites()).toBe(0);
      settings = accountSettingsParse({});
      const accepted = CallToolResultSchema.parse(await client.callTool({ name: 'change_title', arguments: { title: 'Allowed' } }));
      expect(accepted.isError, JSON.stringify(accepted)).not.toBe(true);
      expect(fixture.persistedWrites()).toBe(1);
      expect(fixture.readSharedMetadata()).toMatchObject({ summary: { text: 'Allowed' } });
    }), { getPermissionMode: () => mode });
  });

  it('reports the missing Session to the Agent that requested a title change', async () => {
    const sessionId = 'c111111111111111111111112';
    const missingSessionId = 'nosuchsession123';
    await withTitleHost(sessionId, () => accountSettingsParse({}), async fixture => withMcpClient(fixture.runtime, async client => {
      const accepted = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute',
        arguments: { actionId: 'session.title.set', input: { sessionId, title: 'Updated title' } } }));
      expect(accepted.isError, JSON.stringify(accepted)).not.toBe(true);
      const refused = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute',
        arguments: { actionId: 'session.title.set', input: { sessionId: missingSessionId, title: 'No target' } } }));
      expect(refused.isError).toBe(true);
      const content = refused.content[0];
      expect(content.type === 'text' ? JSON.parse(content.text) : null).toMatchObject({
        errorCode: 'session_not_found', error: `Could not resolve Session: ${missingSessionId}`,
      });
      expect(fixture.persistedWrites()).toBe(1);
    }));
  });

  it('preserves the typed Home refusal when a signed Session metadata read is denied', async () => {
    const sessionId = 'c111111111111111111111112';
    await withTitleHost(sessionId, () => accountSettingsParse({}), async fixture => withMcpClient(fixture.runtime, async client => {
      fixture.refuseSessionRead();
      const refused = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute',
        arguments: { actionId: 'session.title.set', input: { sessionId, title: 'Denied title' } } }));
      expect(refused.isError).toBe(true);
      const content = refused.content[0];
      expect(content.type === 'text' ? JSON.parse(content.text) : null).toMatchObject({
        errorCode: 'action_forbidden',
        error: 'Home refused a request outside the scope of this approved Action. If the refusal repeats, report the Action ID.',
        details: { requiredFact: 'verification_purpose' },
      });
      expect(fixture.persistedWrites()).toBe(0);
    }));
  });

  it('refuses another Session’s mode and goal controls at the Plan Action ingress', async () => {
    const sessionId = 'c111111111111111111111114';
    await withTitleHost(sessionId, () => accountSettingsParse({}), async fixture => {
      const other = 'c111111111111111111111115';
      const requests = [
        { actionId: 'session.mode.set', input: { sessionId: other, modeId: 'default' } },
        { actionId: 'session.goal.set', input: { sessionId: other, objective: 'Review the patch' } },
        { actionId: 'session.goal.clear', input: { sessionId: other } },
      ];
      for (const args of requests) {
        const result = await fixture.runtime.executeTool({ toolName: 'action_execute', args });
        expect.soft(result, args.actionId).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
      }
    }, { getPermissionMode: () => 'plan' });
  });

  it('keeps a held Session in Plan when its Agent tries to leave or start work', async () => {
    const sessionId = 'c111111111111111111111116';
    let metadata = createTestMetadata({ flavor: 'codex' });
    const { releaseSessionModeIntent } = await import('@/agent/runtime/identity/metadata/ownerRuntimeFacts');
    await withTitleHost(sessionId, () => accountSettingsParse({}), async fixture => {
      const call = (actionId: string, input: unknown) => fixture.runtime.executeTool({
        toolName: 'action_execute', args: { actionId, input },
      });
      expect(await call('session.title.set', { title: 'Before Plan' })).toMatchObject({ ok: true });
      expect(await call('session.mode.set', { modeId: 'plan' })).toMatchObject({ ok: true });
      const hold = metadata.sessionModeOverrideV1;
      expect(hold?.modeId).toBe('plan');
      const operationsBefore = fixture.daemonOperations().length;
      for (const [actionId, input] of [
        ['session.mode.set', { modeId: 'default' }],
        ['session.goal.set', { objective: 'Implement it' }],
        ['session.spawn_new', { prompt: 'Implement it' }],
        ['execution.run.start', { prompt: 'Implement it' }],
      ] as const) {
        expect.soft(await call(actionId, input), actionId).toMatchObject({
          ok: false, errorCode: 'permission_exceeds_ceiling', error: expect.stringContaining('wait for the person'),
        });
      }
      expect(fixture.daemonOperations()).toHaveLength(operationsBefore);
      if (!hold?.modeId) throw new Error('Expected the Session owner to store its hold');
      metadata = releaseSessionModeIntent(metadata, { modeId: hold.modeId, updatedAt: hold.updatedAt }, hold.updatedAt + 1);
      expect(await call('session.title.set', { title: 'After Plan' })).toMatchObject({ ok: true });
    }, { getMetadataSnapshot: () => metadata, applySessionPlanConfinement: async () => true,
      updateMetadataAsCurrentPublisher: async (update: (current: typeof metadata) => typeof metadata) => { metadata = update(metadata); },
    });
  });

  it('refuses Plan entry for an Agent the host cannot confine', async () => {
    const metadata = createTestMetadata({ flavor: 'pi' });
    await withTitleHost('c111111111111111111111117', () => accountSettingsParse({}), async fixture => {
      expect(await fixture.runtime.executeTool({ toolName: 'action_execute', args: {
        actionId: 'session.mode.set', input: { modeId: 'plan' },
      } })).toMatchObject({ ok: false, errorCode: 'session_plan_confinement_unavailable', error: expect.stringContaining('wait for the person') });
      expect(fixture.daemonOperations()).toHaveLength(0);
      expect(metadata.sessionModeOverrideV1).toBeUndefined();
    }, { getMetadataSnapshot: () => metadata });
  });

  it('uses account action settings for in-session MCP approval policy when provided', async () => {
    const settings = accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {
      'session.title.set': { approvalRequiredSurfaces: ['agent'] },
    } } });
    await withTitleHost('c111111111111111111111113', () => settings, async fixture => {
      const result = await fixture.runtime.executeTool({ toolName: 'change_title', args: { title: 'Unapproved title' } });
      expect(result).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
      expect(fixture.persistedWrites()).toBe(0);
    });
  });

  it('executes native Agent tool calls through the live Session authority and policy owner', async () => {
    const sessionId = 'sess_native_agent_tool_1';
    const causalPermissionAuthority = {
      kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only',
    } as const;
    const operations: Array<Parameters<Parameters<typeof createSessionDaemonAuthorityFixture>[0]['execute']>[0]> = [];
    const daemon = await createSessionDaemonAuthorityFixture({ sessionId, agentStartPolicy: accountSettingsParse({}), execute: async operation => {
      operations.push(operation);
      return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    } });
    const runtime = createHappierMcpServer(hostClient(sessionId, {
      getPermissionMode: () => 'yolo',
      getActiveTurnPermissionWitness: () => ({ turnId: 'native-turn', causalPermissionAuthority }),
      getActiveTurnAdmissionWitness: () => ({
        turnId: 'native-turn', inputId: 'native-input', userMessageSeq: 1, userMessageSeqs: [1],
        callerPermissionMode: 'yolo', causalPermissionAuthority,
        agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      }),
    }), { requiredDirectActionIds: ['session.transcript.get'], sessionInputVia: 'action' });
    try {
      const denied = await runtime.executeTool({ toolName: 'action_execute', args: {
        actionId: 'session.spawn_new', input: { prompt: 'Spawn a helper' },
      }, toolCallId: 'native_tool_call_1' });
      expect(denied).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling', error: expect.stringContaining('read-only') });
      await runtime.executeTool({ toolName: 'session_transcript_get', args: { limit: 10 },
        toolCallId: 'native_tool_call_2' });
      expect(operations).toMatchObject([
        { kind: 'action.execute', actionId: 'session.transcript.get',
          input: { sessionId, limit: 10 }, toolCallId: 'native_tool_call_2', surface: 'agent' },
      ]);
    } finally { await runtime.mcp.close(); await daemon.close(); }
  });

  it('passes the live session backend target into action executor deps', async () => {
    const captured: { params?: any } = {};

    vi.doMock('@/session/actions/createCliActionExecutorHarness', () => ({
      createCliActionExecutorHarness: (params: any) => {
        captured.params = params;
        return {
          executor: {
            execute: vi.fn(async () => ({ ok: true, result: { ok: true } })),
          },
        };
      },
    }));

    const { createHappierMcpServer } = await import('@/mcp/createHappierMcpServer');

    await requestActionFromHarness(createHappierMcpServer({
      sessionId: 'sess_mcp_live_backend_target_1',
      ...catalogHostTurn,
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: { invokeLocal: async () => ({}) },
      updateMetadata: () => {},
      getMetadataSnapshot: () => ({ path: '/repo/current' }),
      getBackendTarget: () => ({
        kind: 'backend',
        backendId: 'review-bot',
        sourceKind: 'configured',
        configuredBackendId: 'review-bot',
      }),
    } as any));

    expect(captured.params).toBeDefined();
    expect(captured.params.getCurrentSessionBackendTarget()).toEqual({
      kind: 'backend',
      backendId: 'review-bot',
      sourceKind: 'configured',
      configuredBackendId: 'review-bot',
    });
  });

  it('suppresses retained memory hits outside the session bound to an unauthenticated MCP client', async () => {
    const captured: { overrides?: any } = {};
    vi.doMock('@/session/actions/createCliActionExecutorHarness', () => ({
      createCliActionExecutorHarness: (_params: unknown, overrides: any) => {
        captured.overrides = overrides;
        return { executor: { execute: vi.fn(async () => ({ ok: true, result: { ok: true } })) } };
      },
    }));

    const { createHappierMcpServer } = await import('@/mcp/createHappierMcpServer');
    await requestActionFromHarness(createHappierMcpServer({
      sessionId: 'bound-session',
      ...catalogHostTurn,
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: {
        invokeLocal: async () => ({
          v: 1,
          ok: true,
          hits: [
            {
              sessionId: 'bound-session',
              seqFrom: 1,
              seqTo: 1,
              createdAtFromMs: 1,
              createdAtToMs: 1,
              summary: 'readable',
              score: 1,
            },
            {
              sessionId: 'revoked-session',
              seqFrom: 1,
              seqTo: 1,
              createdAtFromMs: 1,
              createdAtToMs: 1,
              summary: 'retained after revocation',
              score: 0.5,
            },
          ],
        }),
      },
      updateMetadata: () => {},
    } as any, { credentials: null } as any));

    await expect(captured.overrides.daemonMemorySearch({
      query: { v: 1, query: 'retained', scope: { type: 'global' }, mode: 'hints' },
    })).resolves.toEqual(expect.objectContaining({
      ok: true,
      hits: [expect.objectContaining({ sessionId: 'bound-session' })],
    }));
  });

  it('rejects an unauthenticated memory window outside the MCP-bound Session before daemon RPC', async () => {
    const captured: { overrides?: any } = {};
    const invokeLocal = vi.fn(async () => ({ v: 1, snippets: [], citations: [] }));
    vi.doMock('@/session/actions/createCliActionExecutorHarness', () => ({
      createCliActionExecutorHarness: (_params: unknown, overrides: any) => {
        captured.overrides = overrides;
        return { executor: { execute: vi.fn(async () => ({ ok: true, result: { ok: true } })) } };
      },
    }));

    const { createHappierMcpServer } = await import('@/mcp/createHappierMcpServer');
    await requestActionFromHarness(createHappierMcpServer({
      sessionId: 'bound-session',
      ...catalogHostTurn,
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: { invokeLocal },
      updateMetadata: () => {},
    } as any, { credentials: null } as any));

    await expect(captured.overrides.daemonMemoryGetWindow({
      sessionId: 'other-session',
      seqFrom: 1,
      seqTo: 2,
    })).rejects.toMatchObject({ code: 'not_authenticated' });
    expect(invokeLocal).not.toHaveBeenCalled();
  });

  it('passes live session location into action executor deps', async () => {
    const captured: { params?: any } = {};

    vi.doMock('@/session/actions/createCliActionExecutorHarness', () => ({
      createCliActionExecutorHarness: (params: any) => {
        captured.params = params;
        return {
          executor: {
            execute: vi.fn(async () => ({ ok: true, result: { ok: true } })),
          },
        };
      },
    }));

    const { createHappierMcpServer } = await import('@/mcp/createHappierMcpServer');

    await requestActionFromHarness(createHappierMcpServer({
      sessionId: 'sess_mcp_live_location_1',
      ...catalogHostTurn,
      getServerBinding: getTestServerBinding,
      rpcHandlerManager: { invokeLocal: async () => ({}) },
      updateMetadata: () => {},
      getMetadataSnapshot: () => ({
        permissionMode: 'bypassPermissions',
        permissionModeUpdatedAt: 10,
      }),
      getCurrentSessionLocation: () => ({
        path: '/repo/current',
        host: 'studio-mac',
        machineId: 'machine-1',
      }),
    } as any));

    expect(captured.params).toBeDefined();
    expect(captured.params.rawSession).toEqual({
      metadata: {
        permissionMode: 'bypassPermissions',
        permissionModeUpdatedAt: 10,
      },
      path: '/repo/current',
      host: 'studio-mac',
      machineId: 'machine-1',
    });
  });





  it('dispatches registered tools using the agent surface (internal MCP)', async () => {
    const settings = accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {
      'session.title.set': { disabledSurfaces: ['mcp'] },
    } } });
    await withTitleHost('c111111111111111111111114', () => settings, async fixture => withMcpClient(fixture.runtime, async client => {
      expect((await client.listTools()).tools.map(tool => tool.name)).toContain('change_title');
      const accepted = CallToolResultSchema.parse(await client.callTool({ name: 'change_title', arguments: { title: 'Agent title' } }));
      expect(accepted.isError, JSON.stringify(accepted)).not.toBe(true);
      expect(fixture.readSharedMetadata()).toMatchObject({ summary: { text: 'Agent title' } });
    }));
  });

  it('routes change_title through the action executor (so approvals/enablement apply)', async () => {
    const settings = accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {
      'session.title.set': { enabled: false },
    } } });
    await withTitleHost('c111111111111111111111115', () => settings, async fixture => {
      const result = await fixture.runtime.executeTool({ toolName: 'change_title', args: { title: 'Must not commit' } });
      expect(result).toMatchObject({ ok: false, errorCode: 'action_disabled' });
      expect(fixture.persistedWrites()).toBe(0);
    });
  });

  it('commits a credentialless Session title through its daemon once without a redundant local write', async () => {
    await withTitleHost('c111111111111111111111116', () => accountSettingsParse({}), async fixture => {
      const path = process.env[HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY];
      if (!path) throw new Error('Expected the Session daemon authority path');
      const authority = await readCurrentRunnerAgentRuntimeDaemonServiceAuthority({
        happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
        path, expectedSessionId: 'c111111111111111111111116',
      });
      if (!authority) throw new Error('Expected current Session daemon authority');
      const probe = await fetch(`http://127.0.0.1:${authority.httpPort}/`, { method: 'HEAD' });
      expect(probe.status).toBe(404);
      await withMcpClient(fixture.runtime, async client => {
        const result = CallToolResultSchema.parse(await client.callTool({ name: 'change_title', arguments: { title: 'New title' } }));
        expect(result.isError, JSON.stringify(result)).not.toBe(true);
        const text = result.content.find(block => block.type === 'text');
        expect(text?.type === 'text' ? JSON.parse(text.text) : null).toMatchObject({ success: true, title: 'New title' });
      });
      expect(fixture.readSharedMetadata()).toMatchObject({ summary: { text: 'New title' } });
      expect(fixture.persistedWrites()).toBe(1);
      expect(fixture.localWrites()).toBe(0);
    });
  });

});
