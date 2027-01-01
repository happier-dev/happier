import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { buildBackendTargetKeyV2, FeaturesResponseSchema, SessionUsageLimitRecoveryV1Schema, SessionRuntimeIssueV1Schema, type SessionRuntimeIssueV1 } from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { buildSessionRunnerUnavailableRefusal } from '@happier-dev/protocol/rpcErrors';
import type { SessionActionRpcOriginV1 } from '@happier-dev/protocol/socketRpc';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { materializeWorkflowAcceptedSnapshotV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { DISCUSSION_AGENT_POST_EVENT_V1, DiscussionAgentPostResponseV1Schema, DiscussionDetailsResponseV1Schema } from '@happier-dev/protocol/discussions/api';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createBaseSessionForAttach } from '@/agent/runtime/createBaseSessionForAttach';
import type { ExecutionRunAppliedParentSelection } from '@/agent/runtime/bridges/executionRun/runtime/openInputs';
import { buildRestrictedSessionRuntime, readRestrictedSessionLaunchPrincipal } from '@/agent/runtime/sessionAttachPayload';
import { createSessionAttachFile } from '@/daemon/sessionAttachFile';
import { createSessionRpcAuthorization } from '../sessionRpcAuthorization';
import type { RpcLocalActionContext } from '@/api/rpc/types';
import { ApiMachineClient } from '@/api/apiMachine';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { applyRunnerMcpSessionContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { createWorkspaceWritesPolicyPreparation } from '@/session/roles/workspaceWritesPolicyPreparation';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { API_TOKEN_FULL_GRANT_V1, type CallerInputConstraintsV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { configuration, reloadConfiguration } from '@/configuration';
import * as persistence from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createRoleSourceReader } from '@/session/roles/roleSources';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { readPluginRoleSources } from '@/plugins/projection/registry/roles';
import { createSessionRoleContext } from '@/session/roles/sessionRoleContext';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { prepareActiveAccountRoleOverrides } from '@/settings/prompts/hydratePromptLibraryCatalog';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken,
  readAccountRoleOverridesFromSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withTempDir } from '@/testkit/fs/tempDir';
import { registerSessionClientRuntimeHandlers } from './registerSessionClientRuntimeHandlers';
import type { RegisteredSessionStateFieldMutationV1 } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { logger } from '@/ui/logger';
import { createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@/daemon/workflows/workflowRunStorageClient';
import { DurableWorkflowCoordinatorStore } from '@/daemon/workflows/production';
import { workflowInvocationKey } from '@/daemon/workflows/coordinator';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';

const homes: Server[] = [];

// Same decoder-valid Account token vector as the Session runtime-catalog suite.
// Home authentication is the genuine loopback HTTP boundary in this test.
function accountToken(sub: string): string {
  return `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.`;
}

afterEach(async () => {
  resetInMemoryAccountSettingsContextForTests();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(homes.splice(0).map(home => new Promise<void>((resolve, reject) => {
    home.close(error => error ? reject(error) : resolve());
  })));
});

async function home(settingsVersion: number, rawSettings: Readonly<Record<string, unknown>>, roleCatalog = false, usageLimitRecovery?: boolean,
  onStalledMutation?: () => void, handleRequest?: (request: IncomingMessage, response: ServerResponse) => boolean) {
  let usageLimitIssue: SessionRuntimeIssueV1 | null = null;
  const settingsResponse = AccountSettingsV2GetResponseSchema.parse({
    version: settingsVersion, content: { t: 'plain', v: rawSettings },
  });
  const requests: Array<Readonly<{ method: string | undefined; path: string | undefined;
    authorization: string | undefined; settingsResponse?: typeof settingsResponse }>> = [];
  const server = createServer((request, response) => {
    if (onStalledMutation && request.method === 'POST' && request.url === '/v2/sessions/access-grants/set') {
      request.resume();
      request.on('end', onStalledMutation);
      return;
    }
    const isSettingsRead = request.method === 'GET' && request.url === '/v2/account/settings';
    requests.push({ method: request.method, path: request.url, authorization: request.headers.authorization,
      ...(isSettingsRead ? { settingsResponse } : {}) });
    response.setHeader('Content-Type', 'application/json');
    if (handleRequest?.(request, response)) return;
    if (usageLimitRecovery !== undefined && request.url === '/v1/features') {
      response.end(JSON.stringify(FeaturesResponseSchema.parse({ features: { sessions: {
        enabled: true, usageLimitRecovery: { enabled: usageLimitRecovery },
      } } })));
    } else if (usageLimitRecovery !== undefined && request.method === 'GET' && request.url?.startsWith('/v2/sessions/')) {
      const sessionId = decodeURIComponent(new URL(request.url, 'http://fixture.local').pathname.slice('/v2/sessions/'.length));
      response.end(JSON.stringify({ session: createSessionRecordFixture({ id: sessionId,
        latestTurnStatus: usageLimitIssue ? 'failed' : null, lastRuntimeIssue: usageLimitIssue,
      }) }));
    } else if (isSettingsRead) {
      response.once('finish', () => server.emit('settings-read'));
      response.end(JSON.stringify(settingsResponse));
    }
    else if (roleCatalog && request.method === 'GET' && request.url === '/v1/account/encryption/currentness') {
      response.end(JSON.stringify({ mode: 'plain', version: 1, settingsVersion,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    } else if (roleCatalog && request.method === 'GET' && request.url === '/v1/account/entity-rows/prompt-library') {
      response.end(JSON.stringify(PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed',
        rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
          content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) })));
    } else if (roleCatalog && request.method === 'GET' && request.url === '/v1/account/entity-rows/profiles/transfer') {
      response.end(JSON.stringify({ status: 'absent' }));
    } else if (roleCatalog && request.method === 'GET' && request.url === '/v2/account/settings/history') {
      response.end(JSON.stringify({ snapshots: [] }));
    } else if (roleCatalog && request.method === 'GET' && request.url?.startsWith('/v1/artifacts?')) {
      response.end(JSON.stringify(artifactListResponse(request.url, [])));
    } else { response.statusCode = 404; response.end('{}'); }
  });
  const settingsRead = once(server, 'settings-read');
  homes.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing Home loopback address');
  return { url: `http://127.0.0.1:${address.port}`, requests, settingsResponse, settingsRead, server,
    setUsageLimitIssue: (issue: SessionRuntimeIssueV1 | null) => { usageLimitIssue = issue; },
  };
}

/** An idle native root Session with its real Account, Role and RPC owners. */
async function withNativeRootSession(run: (session: Readonly<{ rpc: RpcHandlerManager; owner: Awaited<ReturnType<typeof home>>;
  credentials: Readonly<{ token: string; encryption: null }>; mutations: RegisteredSessionStateFieldMutationV1[]; settingsReads: number;
  sessionId: string; serverId: string; machineId: string; directory: string }>) => Promise<void>,
  selected: Parameters<typeof createTestMetadata>[0] = {}, { roleOverrides = {}, workDepth = 0, workDepthLimit }: Readonly<{ roleOverrides?: Readonly<Record<string, RoleOverrideV1>>; workDepth?: number; workDepthLimit?: number }> = {}) {
  const credentials = { token: accountToken('workflow-root-role-owner'), encryption: null } as const;
  const owner = await home(11, { schemaVersion: 6, workDepthLimit, actionsSettingsV1: { v: 1, actions: {},
    approvalWaivedSurfaces: { 'session.role.set': ['agent'] } } }, true, undefined, undefined, (request, response) => {
      if (request.method === 'GET' && request.url === '/v1/account/entity-rows/prompt-library') {
        response.end(JSON.stringify(PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed',
          rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1, content: { t: 'plain',
            v: key === 'role-overrides' ? { key, value: { v: 1, overrides: roleOverrides } } : emptyPromptLibraryRecordV1(key) } })) })));
        return true;
      }
      if (request.method !== 'GET' || request.url !== AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return false;
      response.end(JSON.stringify(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] })));
      return true;
  });
  await withTempDir('happier-workflow-root-role-', async directory => {
    await runWithServerHttpBaseUrl(owner.url, async () => {
      const sessionId = 'workflow-root-role-lead';
      const machineId = 'workflow-root-role-machine';
      const serverId = 'workflow-root-role-home';
      const backendTarget = { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } as const;
      const metadata = createTestMetadata({ path: directory, machineId, flavor: 'codex', ...selected });
      const bootstrap = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking',
        publication: 'invocation', honorAccountSettingsModeEnv: false });
      const scopeKey = bootstrap.scopeKey;
      if (!scopeKey) throw new Error('Missing prepared root Account scope');
      const operation = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: { ...bootstrap, scopeKey },
        serverHttpBaseUrl: owner.url, isCurrent: async () => true });
      const pluginRegistry = createResolvedContributionRegistry({});
      const readRoleSources = createRoleSourceReader({ accountId: 'workflow-root-role-owner',
        artifactStore: createCredentialedAccountArtifactStore(credentials),
        readPluginRoles: () => readPluginRoleSources(pluginRegistry),
        readRawAccountSettings: async () => operation.readSnapshot()?.rawSettings ?? {} });
      const nativeSelection = { status: 'applied', backendTarget, modelId: 'gpt-6.1-terra', connectedServices: null } as const;
      // Native Agent readback and Socket.IO are system boundaries; Account,
      // Role preparation, receiving registration and Workflow admission stay real.
      const controls = { readAppliedChildSelection: async () => nativeSelection };
      const roleContext = createSessionRoleContext({ readMetadata: () => metadata,
        readOrganization: async () => ({}), readRoleSources,
        readOperationContext: () => operation,
        readAccountRoleOverrides: () => {
          const snapshot = operation.readSnapshot();
          return snapshot ? readAccountRoleOverridesFromSnapshot(snapshot)
            : { status: 'unavailable', reason: 'scope-retired' };
        },
        prepareAccountRoleOverrides: async signal => { await prepareActiveAccountRoleOverrides({ credentials,
          scopeKey, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
          operationContext: operation, signal }); },
        readDefaultEngine: () => ({ agentTargetKey: buildBackendTargetKeyV2(backendTarget) }),
        readAppliedChildSelection: controls.readAppliedChildSelection,
      });
      await roleContext.prepare();
      expect(await roleContext.readAccountOverrides()).toMatchObject({ status: 'ready' });
      expect(await roleContext.readAppliedChildSelection?.()).toMatchObject({ status: 'applied', modelId: 'gpt-6.1-terra' });
      expect(operation.readSnapshot()).toMatchObject({ source: 'network', settingsVersion: 11,
        scopeKey, settings: bootstrap.settings });
      const settingsReads = owner.requests.filter(request => request.method === 'GET' && request.path === '/v2/account/settings').length;
      expect(settingsReads).toBeGreaterThan(0);
      const socket = createApiSessionSocketStub();
      const parent = new ApiSessionClient(credentials.token, createPlainSessionFixture({ id: sessionId, metadata, workDepth }), {
        metadataAuthority: { kind: 'owner', credentials },
        transport: { serverId, serverUrl: owner.url,
          createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
      });
      const runtimeSession = applyRunnerMcpSessionContext(parent, { getSessionRoleContext: () => roleContext,
        getBackendTarget: () => backendTarget, readRoleSources });
      parent.setSessionRuntimeControls(controls);
      const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', localMachineId: machineId,
        authorizeRequest: async () => ({ ok: true }), logger: () => {} });
      const mutations: RegisteredSessionStateFieldMutationV1[] = [];
      const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
      const registration = registerSessionClientRuntimeHandlers({ rpcHandlerManager: rpc, sessionId,
        token: credentials.token, serverId, serverUrl: owner.url, localMachineId: machineId,
        readOwnerAccountCredentials: async () => credentials, session: runtimeSession,
        metadataPath: directory, metadata, getSessionMetadata: () => metadata, sessionRuntimeControls: controls,
        enqueueRegisteredSessionStateFieldMutation: async mutation => { mutations.push(mutation); },
        enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
        enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
        sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
        getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
        persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
      });
      try {
        await run({ rpc, owner, credentials, mutations, settingsReads, sessionId, serverId, machineId, directory });
      } finally { await registration.dispose(); await parent.close(); }
    });
  });
}

describe('Session RPC owner Home Settings custody', () => {
  it.each(['enabled', 'disabled', 'unknown', 'storage_unavailable', 'run_access_denied'] as const)(
    'publishes an accepted Workflow return through the captured Home Action owner (%s)', async scenario => {
    vi.stubEnv('HAPPIER_BUILD_FEATURES_ALLOW', 'automations,workflows');
    vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', '');
    const diagnostics = vi.spyOn(logger, 'infoFile');
    const accountId = 'workflow-owner';
    const serverId = 'srv_workflow_owner_home';
    const sessionId = 'workflow-receiver';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const recordId = 'invocation';
    const workflow = { purpose: 'invocation' as const, runId, invocationRecordId: recordId };
    const localId = deriveWorkflowSessionInputLocalIdV2(workflow);
    const discussion = { serverId, discussionId: 'discussion' };
    const addressing = { discussionId: discussion.discussionId, messageId: 'question', throughSeq: 2, participantSessionId: sessionId };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
    }, blocks: [{ kind: 'step', id: 'answer', document: { text: 'Answer', references: [], attachments: [] },
      input: [], result: { kind: 'text' }, execution: { conversation: { kind: 'fresh' } } }] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', discussion: { discussion, messageId: 'question', throughSeq: 2 } },
        resultDelivery: { kind: 'originating_discussion', discussion, messageId: 'question', throughSeq: 2 },
        authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error('Workflow fixture admission failed');
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot }));
    const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'machine', accountId,
      origin: { kind: 'direct' }, acceptedEnvelope });
    const root = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: 'root', sequence: '0',
        parentRecordId: null, memberOrdinal: '0', attempt: '0' }, progress: { kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: '$root', scope: [] }, blockKind: 'root', attempt: '0', logicalInvocationRecordId: 'root' } }));
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'unused',
      rootInvocation: { id: 'root', contentEnvelope: root } });
    const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, rootRecordId: 'root',
      revision: storage.run().revision, checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: 'root', nextSequence: '1',
        frontier: { nextBlockOrdinal: 0, paused: false } }, storage,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } } });
    const key = workflowInvocationKey({ runId, blockId: 'answer', scope: [], attempt: 0 });
    await store.ensureIntent({ key, recordId, runId, blockId: 'answer', path: { blockId: 'answer', scope: [] },
      blockKind: 'step', memberOrdinal: '0', attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
    await store.commitFact({ key, lifecycle: 'completed', result: 'Accepted answer',
      execution: { kind: 'session', sessionId, localInputId: localId } });
    const ownerCredentials = { token: accountToken(accountId), encryption: null } as const;
    const owner = await home(11, { schemaVersion: 6 }, true, undefined, undefined, (request, response) => {
      if (request.method === 'GET' && request.url === '/v1/features') {
        response.end(JSON.stringify(identitySnapshot.features));
        return true;
      }
      if (request.method === 'GET' && request.url === '/v1/auth/ping') {
        response.end('{}');
        return true;
      }
      if (request.method === 'GET' && request.url?.endsWith('/reply')) {
        response.end(JSON.stringify({ v: 1, status: 'available', progress: { v: 1, mode: 'wait', workflow,
          discussion: addressing, acceptedTurnId: 'turn', disposition: 'inline',
          outcome: { kind: 'answer', result: { sessionId, messageId: 'native-final' } } } }));
        return true;
      }
      if (request.method === 'GET' && request.url === '/v1/discussions/discussion') {
        response.end(JSON.stringify(DiscussionDetailsResponseV1Schema.parse({ discussion: {
          id: discussion.discussionId, ownerAccountId: accountId, encryptionMode: 'plain',
          anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: 'created',
          titleContent: { t: 'plain', v: { v: 1, title: 'Question' } }, messageSeq: 2, lastReadSeq: 0,
          unreadCount: 2, unreadMentionCount: 0, recentAuthorAccountIds: [accountId], archivedAt: null,
          latestMessage: { id: 'question', localId: 'question-local', seq: 2, authorAccountId: accountId,
            accountActor: { v: 1, accountId, profile: null }, producerV1: null, createdAt: 2 },
          capabilities: { postMessages: true, rename: true, archive: true, restore: false,
            askAgent: true, sendToSession: true, manageAccess: true, leave: false },
        } })));
        return true;
      }
      if (request.method !== 'POST' || request.url !== WORKFLOW_RUN_STORAGE_HTTP_PATH) return false;
      const chunks: Buffer[] = [];
      request.on('data', chunk => chunks.push(Buffer.from(chunk)));
      request.on('end', () => { void (async () => {
        if (scenario === 'storage_unavailable' || scenario === 'run_access_denied') {
          response.statusCode = scenario === 'storage_unavailable' ? 503 : 403;
          response.end(JSON.stringify({ error: scenario }));
          return;
        }
        const raw: unknown = JSON.parse(Buffer.concat(chunks).toString());
        if (!raw || typeof raw !== 'object' || !('operation' in raw) || !('runId' in raw) || raw.runId !== runId) {
          throw new Error('Unexpected Workflow storage request');
        }
        const result = raw.operation === 'get' ? await storage.execute({ operation: 'get', runId })
          : raw.operation === 'invocations.get' && 'invocationId' in raw && raw.invocationId === recordId
            ? await storage.execute({ operation: 'invocations.get', runId, invocationId: recordId }) : null;
        if (!result) throw new Error('Unexpected Workflow storage operation');
        response.end(JSON.stringify(result));
      })().catch(error => { response.statusCode = 500; response.end(JSON.stringify({ error: String(error) })); }); });
      return true;
    });
    const focused = await home(99, { schemaVersion: 6 });
    const identitySnapshot = { status: 'ready' as const, provenance: 'authenticated' as const, features: FeaturesResponseSchema.parse({ features: {
      automations: { enabled: true }, workflows: { enabled: true },
    }, capabilities: { serverIdentity: { serverIdentityId: serverId } } }) };
    let snapshot: CliServerFeaturesSnapshot | undefined = { ...identitySnapshot,
      features: FeaturesResponseSchema.parse({ features: { automations: { enabled: true }, workflows: { enabled: false } } }) };
    const posts: unknown[] = [];
    let observeConnected!: () => void;
    const connectionReady = new Promise<void>(resolve => { observeConnected = resolve; });
    const socket = createApiSessionSocketStub({ onConnect: observeConnected, emitWithAck: (event, payload) => {
      if (event === DISCUSSION_AGENT_POST_EVENT_V1) {
        posts.push(payload);
        return DiscussionAgentPostResponseV1Schema.parse({ v: 1, ok: true, value: { messageSeq: 3, message: {
          id: 'published', discussionId: discussion.discussionId,
          localId: deriveSessionMessageReplyReturnLocalIdV1({ sessionId, localId, acceptedTurnId: 'turn' }),
          seq: 3, authorAccountId: null, accountActor: null, producerV1: null,
          content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Accepted answer' }] } },
          mentionedAccountIds: [], replyTarget: { kind: 'message', messageId: 'question' }, createdAt: 3,
        } } });
      }
      return { ok: true };
    } });
    const metadata = createTestMetadata({ path: '/repo', machineId: 'machine' });
    const parent = new ApiSessionClient(ownerCredentials.token, createPlainSessionFixture({ id: sessionId, metadata }), {
      metadataAuthority: { kind: 'owner', credentials: ownerCredentials }, getServerFeaturesSnapshot: () => identitySnapshot,
      transport: { serverId, serverUrl: owner.url, createSessionSocketTransport: () => ({ socket: socket as never,
        transport: createSocketTransportAdapter(socket as never) }) },
    });
    const rpcLog = vi.fn();
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: rpcLog });
    const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
    const pluginRegistry = createResolvedContributionRegistry({});
    const registration = registerSessionClientRuntimeHandlers({
      rpcHandlerManager: rpc, token: ownerCredentials.token, serverId, serverUrl: owner.url,
      readOwnerAccountCredentials: async () => ownerCredentials, getServerFeaturesSnapshot: () => snapshot,
      readRoleSources: createRoleSourceReader({ accountId, artifactStore: createCredentialedAccountArtifactStore(ownerCredentials),
        readPluginRoles: () => readPluginRoleSources(pluginRegistry), readRawAccountSettings: async () => ({ schemaVersion: 6 }) }),
      metadataPath: metadata.path, metadata, sessionId, getSessionMetadata: () => metadata, session: parent,
      enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
      enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
      sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
      getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
      persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
    });
    try {
      await connectionReady;
      // The callback must observe the current captured Home, not freeze registration's disabled bit.
      if (scenario !== 'disabled') snapshot = scenario === 'unknown' ? undefined : identitySnapshot;
      const result = await runWithServerHttpBaseUrl(focused.url, () => rpc.invokeLocal(SESSION_RPC_METHODS.DISCUSSION_AGENT_POST_V1,
        { request: { v: 1, sessionId, discussionId: discussion.discussionId,
          replyReturn: { serverId, requestLocalId: localId, acceptedTurnId: 'turn',
            workflow: { runId, invocationRecordId: recordId, invocationAttempt: '0' } },
          request: { localId: deriveSessionMessageReplyReturnLocalIdV1({ sessionId, localId, acceptedTurnId: 'turn' }),
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Accepted answer' }] } },
            mentionedAccountIds: [], mentionedSessionIds: [], replyTarget: { kind: 'message', messageId: 'question' } } } }));
      const enabled = scenario === 'enabled';
      expect(posts, JSON.stringify({ result, requests: owner.requests.map(({ method, path }) => ({ method, path })),
        rpc: rpcLog.mock.calls.filter(([message]) => message === '[RPC] Request completed'),
        diagnostics: diagnostics.mock.calls.filter(([message]) => typeof message === 'string'
          && (message.includes('workflow_action_failure') || message === '[Session] Role Action refused')) }))
        .toHaveLength(enabled ? 1 : 0);
      expect(result).toMatchObject(enabled ? { v: 1, ok: true }
        : scenario === 'disabled' ? { v: 1, ok: false }
          : { v: 1, ok: false, error: scenario === 'run_access_denied' ? 'discussion_post_denied' : 'discussions_unavailable' });
      expect(owner.requests.some(request => request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH))
        .toBe(scenario !== 'disabled' && scenario !== 'unknown');
      expect(owner.requests.filter(request => request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH)
        .every(request => request.authorization === `Bearer ${ownerCredentials.token}`)).toBe(true);
      expect(focused.requests).toEqual([]);
    } finally { await registration.dispose(); await parent.close(); }
  });
  it.each(['refused', 'invocation', 'retirement'] as const)('settles an attached Run start when the Team visibility grant is %s', async scenario => {
    vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
    let accepted!: () => void;
    const mutationAccepted = new Promise<void>(resolve => { accepted = resolve; });
    let mutationIssued = false;
    const credentials = { token: accountToken('team-owner'), encryption: null } as const;
    const refusal = { error: 'session_team_credential_binding_rejected', reason: 'access_removed' };
    const owner = await home(11, {}, false, undefined,
      scenario === 'refused' ? undefined : () => { mutationIssued = true; accepted(); },
      (request, response) => {
        if (scenario !== 'refused' || request.method !== 'POST' || request.url !== '/v2/sessions/access-grants/set') return false;
        response.statusCode = 409;
        response.end(JSON.stringify(refusal));
        return true;
      });
    const observeExecutionRun = vi.fn();
    const sessionId = 'team-owner-session';
    const metadata = createTestMetadata({});
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
    const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
    const registration = registerSessionClientRuntimeHandlers({
      rpcHandlerManager: rpc, token: credentials.token, serverId: 'team-home', serverUrl: owner.url,
      readOwnerAccountCredentials: async () => credentials,
      metadataPath: metadata.path, metadata, sessionId, getSessionMetadata: () => metadata,
      enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
      enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
      sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
      getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
      persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
      observeExecutionRunPublicState: observeExecutionRun,
    });
    const controller = new AbortController();
    const selection = { kind: 'team_credential_provider_model' as const, resourceId: 'resource', teamId: 'team',
      expectedResourceRevision: 7, agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' }),
      modelId: 'team-model', deliveryMode: 'brokered' };
    const pending = rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
      sessionId,
      intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Delegate.',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      modelId: selection.modelId, teamCredentialModel: selection,
      teamCredentialSessionBindingConsent: { v: 1, sessionId, teamId: selection.teamId,
        resourceId: selection.resourceId, expectedResourceRevision: selection.expectedResourceRevision },
    }, { signal: controller.signal, verifiedPeerAuthority: 'present_user' });
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      if (scenario === 'refused') {
        const result = await pending;
        expect(owner.requests).toContainEqual({ method: 'POST', path: '/v2/sessions/access-grants/set',
          authorization: `Bearer ${credentials.token}` });
        expect(result).toMatchObject({ ok: false, errorCode: refusal.error,
          failureCause: { errorCode: refusal.error, httpStatus: 409, nativeErrorReason: refusal.reason },
          details: { reason: refusal.reason, executionRunStart: { runCreation: 'noRunCreated' } } });
        expect(observeExecutionRun).not.toHaveBeenCalled();
        return;
      }
      const result = await Promise.race([pending, mutationAccepted.then(async () => {
        if (scenario === 'invocation') controller.abort();
        else void registration.dispose();
        return await pending;
      }), new Promise<never>((_, reject) => {
        watchdog = setTimeout(() => reject(new Error('Team visibility cancellation did not settle HTTP')), 2000);
      })]);
      expect(mutationIssued).toBe(true);
      expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown',
        details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    } finally {
      clearTimeout(watchdog);
      owner.server.closeAllConnections();
      await pending;
      await registration.dispose();
    }
  });
  it.each([true, false])('uses the captured Home usage-limit feature decision when the focused Home disagrees (owner enabled=%s)', async ownerEnabled => {
    vi.stubEnv('HAPPIER_BUILD_FEATURES_ALLOW', 'sessions,sessions.usageLimitRecovery');
    vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', '');
    const ownerCredentials = { token: accountToken('usage-feature-owner'), encryption: null } as const;
    const owner = await home(11, {}, false, ownerEnabled);
    const focused = await home(99, {}, false, !ownerEnabled);
    const sessionId = 'usage-feature-owner-session';
    const metadata = createTestMetadata({ machineId: 'usage-feature-owner-machine',
      sessionUsageLimitRecoveryV1: SessionUsageLimitRecoveryV1Schema.parse({
        v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:feature-owner',
        armedAtMs: 1_000, resetAtMs: 5_000, nextCheckAtMs: 5_000, attemptCount: 0,
        maxAttempts: 3, lastProbeError: null, selectedAuth: { kind: 'native' },
        runtimeAuthRecoveryAttemptId: 'runtime-auth-attempt:feature-owner',
      }),
    });
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
    const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
    const registration = registerSessionClientRuntimeHandlers({
      rpcHandlerManager: rpc, token: ownerCredentials.token, serverId: 'usage-feature-owner-home', serverUrl: owner.url,
      readOwnerAccountCredentials: async () => ownerCredentials,
      metadataPath: metadata.path, metadata, sessionId, getSessionMetadata: () => metadata,
      enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
      enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
      sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
      getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
      persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
    });
    try {
      await runWithServerHttpBaseUrl(focused.url, async () => {
        await expect(rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW, { sessionId }))
          .resolves.toMatchObject({ ok: false, errorCode: ownerEnabled
            ? 'session_usage_limit_recovery_control_target_machine_unavailable' : 'feature_disabled' });
        expect(owner.requests).toContainEqual({ method: 'GET', path: '/v1/features', authorization: undefined });
        const machineRequests = owner.requests.filter(request => request.path?.startsWith('/v1/machines/'));
        expect(machineRequests).toEqual(ownerEnabled ? [{ method: 'GET', path: '/v1/machines/usage-feature-owner-machine',
          authorization: `Bearer ${ownerCredentials.token}` }] : []);
        expect(focused.requests).toEqual([]);
      });
    } finally { await registration.dispose(); }
  });
  it('routes a live usage-limit check with current owner credentials to its captured Home', async () => {
    vi.stubEnv('HAPPIER_BUILD_FEATURES_ALLOW', 'sessions,sessions.usageLimitRecovery');
    vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', '');
    const ownerCredentials = { token: accountToken('usage-owner'), encryption: null } as const;
    const owner = await home(11, {}, false, true);
    const focused = await home(99, {}, false, true);
    const sessionId = 'usage-owner-session';
    const metadata = createTestMetadata({ machineId: 'usage-owner-machine',
      sessionUsageLimitRecoveryV1: SessionUsageLimitRecoveryV1Schema.parse({
        v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:owner',
        armedAtMs: 1_000, resetAtMs: 5_000, nextCheckAtMs: 5_000, attemptCount: 0,
        maxAttempts: 3, lastProbeError: null, selectedAuth: { kind: 'native' },
        runtimeAuthRecoveryAttemptId: 'runtime-auth-attempt:owner',
      }),
    });
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
    let credentialsCurrent = true;
    const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
    const registration = registerSessionClientRuntimeHandlers({
      rpcHandlerManager: rpc, token: ownerCredentials.token, serverId: 'usage-owner-home', serverUrl: owner.url,
      readOwnerAccountCredentials: async () => credentialsCurrent ? ownerCredentials : null,
      metadataPath: metadata.path, metadata, sessionId, getSessionMetadata: () => metadata,
      enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
      enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
      sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
      getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
      persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
    });
    const check = () => rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW, { sessionId });
    try {
      await runWithServerHttpBaseUrl(focused.url, async () => {
        // The genuine HTTP boundary refuses the unavailable Machine. Its request
        // still proves the registered route retained the Session's Home and owner.
        await expect(check()).resolves.toMatchObject({ ok: false,
          errorCode: 'session_usage_limit_recovery_control_target_machine_unavailable' });
        expect(owner.requests).toContainEqual({ method: 'GET', path: '/v1/machines/usage-owner-machine',
          authorization: `Bearer ${ownerCredentials.token}` });
        expect(focused.requests.filter(request => request.path?.startsWith('/v1/machines/'))).toEqual([]);
        owner.setUsageLimitIssue(SessionRuntimeIssueV1Schema.parse({
          v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
          agentId: 'claude', agentTurnId: 'new-turn', occurredAt: 2_000,
          usageLimit: { v: 1, resetAtMs: 8_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
        }));
        await expect(check()).resolves.toMatchObject({ ok: false, errorCode: 'unsupported_session_runtime_method' });
        expect(owner.requests.filter(request => request.path?.startsWith('/v1/machines/'))).toHaveLength(1);
        expect(owner.requests).toContainEqual({ method: 'GET', path: `/v2/sessions/${sessionId}`,
          authorization: `Bearer ${ownerCredentials.token}` });
        expect(focused.requests.filter(request => request.path?.startsWith('/v2/sessions/'))).toEqual([]);
        const ownerRequestCount = owner.requests.length;
        credentialsCurrent = false;
        await expect(check()).resolves.toMatchObject({ ok: false,
          errorCode: 'session_usage_limit_recovery_control_session_unavailable' });
        expect(owner.requests).toHaveLength(ownerRequestCount);
      });
    } finally { await registration.dispose(); }
  });
  /** A new Session whose Home answers with the settings of the moment and stores approvals. */
  async function withRunRequests(run: (session: Readonly<{ start: () => Promise<unknown>; run: (method: string) => Promise<unknown>; approvals: () => number;
    settings: { runStart: Readonly<Record<string, unknown>> | 'unreadable'; onRead?: () => void } }>,
    registration: Readonly<{ disposeExecutionRuns: () => Promise<void> }>) => Promise<void>) {
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_TTL_MS', '0');
    vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
    const credentials = { token: accountToken('run-policy-owner'), encryption: null } as const;
    const settings: Parameters<typeof run>[0]['settings'] = { runStart: {} };
    let version = 11;
    const artifacts = new Map<string, Readonly<{ id: string }> & Readonly<Record<string, unknown>>>();
    const owner = await home(version, {}, true, undefined, undefined, (request, response) => {
      const body = request.method === 'GET' && request.url === '/v1/account/encryption' ? { mode: 'plain', updatedAt: 1 }
        : request.method === 'GET' && request.url === '/v2/account/settings' ? { version: ++version, content: { t: 'plain', v: { schemaVersion: 6,
          actionsSettingsV1: { v: 1, actions: { 'execution.run.start': settings.runStart } } } } } : null;
      if (body && 'version' in body) {
        settings.onRead?.();
        if (settings.runStart === 'unreadable') response.statusCode = 500;
      }
      if (body) {
        response.end(JSON.stringify(response.statusCode === 500 ? {} : body));
        return true;
      }
      const stored = request.method === 'GET' && artifacts.get(request.url?.slice('/v1/artifacts/'.length) ?? '');
      if (stored) response.end(JSON.stringify(stored));
      if (stored) return true;
      if (request.method !== 'POST' || (request.url !== '/v1/artifacts' && request.url !== '/v1/artifacts/read')) return false;
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id: string };
        if (request.url === '/v1/artifacts/read') {
          response.end(JSON.stringify(artifactReadResponse(input, id => artifacts.get(id) ?? null).data));
          return;
        }
        artifacts.set(input.id, { ...input, ownerAccountId: 'run-policy-owner', access: 'owner', encryptionMode: 'plain',
          publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        response.end(JSON.stringify({ id: input.id, headerVersion: 1, bodyVersion: 1 }));
      });
      return true;
    });
    const sessionId = 'run-policy-session';
    const metadata = createTestMetadata({ machineId: 'session-machine' });
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
    const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
    const registration = registerSessionClientRuntimeHandlers({
      rpcHandlerManager: rpc, token: credentials.token, serverId: 'session-owner-home', serverUrl: owner.url,
      readOwnerAccountCredentials: async () => credentials,
      metadataPath: metadata.path, metadata, sessionId, getSessionMetadata: () => metadata,
      enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
      enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
      sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
      getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
      persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
    });
    let requests = 0;
    const start = () => rpc.handleRequest({ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
      params: ExecutionRunStartRequestSchema.parse({ intent: 'plan', backendTarget: { kind: 'backend', backendId: 'not-installed',
        configuredBackendId: 'not-installed', sourceKind: 'configured' }, instructions: 'Return a plan.', permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' }),
      requestId: `start-${++requests}`, callerAuthority: 'account_automation' });
    const runRequest = (method: string) => rpc.handleRequest({ method: `${sessionId}:${method}`, params: { runId: 'earlier-run' },
      requestId: `run-${++requests}`, callerAuthority: 'present_user' });
    const approvals = () => owner.requests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts').length;
    try {
      await runWithServerHttpBaseUrl(owner.url, () => run({ start, run: runRequest, approvals, settings }, registration));
    } finally { await registration.dispose(); }
  }
  const ask = { enabled: true, approvalRequiredSurfaces: ['rpc'] };
  // The start got past the Account's choice and stopped at the Agent this Home doesn't have.
  const startedWithoutAsking = { ok: false, errorCode: 'execution_run_contribution_snapshot_unavailable' };
  it.each([
    { choice: 'Ask first', runStart: ask, first: { kind: 'approval_request_created' }, approvals: 1 },
    { choice: 'Off', runStart: { enabled: false }, first: { ok: false, errorCode: 'action_disabled' }, approvals: 0 },
  ])('holds the first Run request of a new Session to $choice, and each later one to the settings of that moment', async ({ runStart, first, approvals: asked }) => {
    await withRunRequests(async ({ start, approvals, settings }) => {
      settings.runStart = runStart;
      expect(await start()).toMatchObject(first);
      expect(approvals()).toBe(asked);
      settings.runStart = {};
      expect(await start()).toMatchObject(startedWithoutAsking);
      settings.runStart = runStart;
      expect(await start()).toMatchObject(first);
      expect(approvals()).toBe(asked * 2);
    });
  });
  it('starts no Run while the Account settings cannot be read, and still reads and stops one', async () => {
    await withRunRequests(async ({ start, run, approvals, settings }) => {
      const refused = { ok: false, errorCode: 'server_unreachable',
        details: { executionRunStart: { runCreation: 'noRunCreated' } } };
      settings.runStart = 'unreadable';
      expect(await start()).toMatchObject(refused);
      settings.runStart = ask;
      expect(await start()).toMatchObject({ kind: 'approval_request_created' });
      settings.runStart = 'unreadable';
      expect(await start()).toMatchObject(refused);
      expect(approvals()).toBe(1);
      // Both reach the Run owner, which answers that this Run isn't there.
      for (const method of [SESSION_RPC_METHODS.EXECUTION_RUN_GET, SESSION_RPC_METHODS.EXECUTION_RUN_STOP]) {
        expect(await run(method)).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
      }
    });
  });
  it('creates no approval for a request whose Session ended while its settings were read', async () => {
    await withRunRequests(async ({ start, approvals, settings }, registration) => {
      settings.runStart = ask;
      expect(await start()).toMatchObject({ kind: 'approval_request_created' });
      settings.onRead = () => { void registration.disposeExecutionRuns(); };
      expect(await start()).toMatchObject(buildSessionRunnerUnavailableRefusal());
      expect(approvals()).toBe(1);
    });
  });
  it('keeps an attached agentDefault start Account refusal typed without caller Machine context', async () => {
    vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
    const sessionId = 'default-child-owner-session';
    const metadata = createTestMetadata({});
    delete metadata.machineId;
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
    const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
    const registration = registerSessionClientRuntimeHandlers({
      rpcHandlerManager: rpc, token: accountToken('unavailable-owner'), serverId: 'session-owner-home', serverUrl: 'http://owner.invalid',
      readOwnerAccountCredentials: async () => null,
      metadataPath: metadata.path, metadata, sessionId, getSessionMetadata: () => metadata,
      enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
      enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
      sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
      getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
      persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
    });
    try {
      const result = await rpc.handleRequest({ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
        params: ExecutionRunStartRequestSchema.parse({ intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          instructions: 'Delegate with the Agent default.', childSelection: 'agentDefault', permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' }), callerAuthority: 'present_user' });
      expect(result).toMatchObject({ ok: false, errorCode: 'provider_authorization_changed',
        details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    } finally { await registration.dispose(); }
  });
  it.each(['before the request', 'while its settings are read'] as const)('answers a Run start as a Session without a ready runner once its process is ending (%s)', async ending => {
    vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
    const sessionId = 'ending-session';
    const metadata = createTestMetadata({});
    delete metadata.machineId;
    const credentials = { token: accountToken('ending-session-owner'), encryption: null } as const;
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
    const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
    const registration = registerSessionClientRuntimeHandlers({
      rpcHandlerManager: rpc, token: credentials.token, serverId: 'session-owner-home', serverUrl: 'http://owner.invalid',
      readOwnerAccountCredentials: async () => { void registration.disposeExecutionRuns(); return credentials; },
      metadataPath: metadata.path, metadata, sessionId, getSessionMetadata: () => metadata,
      enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
      enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
      sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
      getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
      persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
    });
    try {
      if (ending === 'before the request') await registration.disposeExecutionRuns();
      const result = await rpc.handleRequest({ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
        params: ExecutionRunStartRequestSchema.parse({ intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          instructions: 'Delegate with the Agent default.', childSelection: 'agentDefault', permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' }), callerAuthority: 'present_user' });
      // The same answer the Session gives once it is closed; the Account did not change.
      expect(result).toMatchObject({ ok: false, ...buildSessionRunnerUnavailableRefusal(),
        details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    } finally { await registration.dispose(); }
  });
  it.each([
    { session: 'guest', runtimePrincipalAccountId: 'guest-account' },
    { session: 'owner', runtimePrincipalAccountId: 'machine-owner' },
  ] as const)('decides a Run start once from the Session runtime principal ($session)', async ({ session, runtimePrincipalAccountId }) => {
    vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
    const sessionId = `run-start-${session}-session`;
    const metadata = createTestMetadata({});
    delete metadata.machineId;
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
    const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
    // The Session process holds the Machine owner's bearer; the runtime principal is the Session's Account.
    const registration = registerSessionClientRuntimeHandlers({
      rpcHandlerManager: rpc, token: accountToken('machine-owner'), runtimePrincipalAccountId,
      serverId: 'session-owner-home', serverUrl: 'http://owner.invalid', readOwnerAccountCredentials: async () => null,
      metadataPath: metadata.path, metadata, sessionId, getSessionMetadata: () => metadata,
      enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
      enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
      sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
      getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
      persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
    });
    try {
      // The person's own Run start from the app reaches the Session's start owner through this RPC.
      const start = ExecutionRunStartRequestSchema.parse({ intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'Delegate with the Agent default.', childSelection: 'agentDefault', permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' });
      const noRunCreated = { executionRunStart: { runCreation: 'noRunCreated' } };
      // Past the guest decision the owner's start reaches the Account owner, which is unavailable here.
      const decided = session === 'guest'
        ? { ok: false, errorCode: 'requester_account_material_unavailable', details: noRunCreated,
          failureCause: { phase: 'execution_authorization', nativeErrorReason: 'session_runs_without_requester_sign_in' } }
        : { ok: false, errorCode: 'provider_authorization_changed', details: noRunCreated };
      const result = await rpc.handleRequest({ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
        params: start, callerAuthority: 'present_user' });
      expect(result).toMatchObject(decided);
      if (session === 'guest') {
        // Ensure-or-start without a Run id creates a Run too, so the guest gets the same refusal.
        const ensured = await rpc.handleRequest({ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START}`,
          params: { start }, callerAuthority: 'present_user' });
        expect(ensured).toMatchObject(decided);
      }
    } finally { await registration.dispose(); }
  });
  it('passes a Restricted Session owner’s provider-safe Run start and its selection refusals through', async () => {
    await withTempDir('happier-restricted-session-run-', async (directory) => {
      vi.stubEnv('HAPPIER_HOME_DIR', directory);
      vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
      reloadConfiguration();
      try {
        const sessionId = 'restricted-brokered-run-session';
        const serverId = 'restricted-brokered-run-home';
        const machineId = 'lender-machine';
        const serverUrl = 'http://owner.invalid';
        const requester = 'session-requester';
        const hostToken = accountToken('machine-owner');
        const proof = {
          [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'home-signed-start',
          [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'machine-signature',
          [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'session.spawn_new',
          [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: 'session-target',
        } as const;
        const backendTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const model = { kind: 'team_credential_provider_model', teamId: 'lender-team', resourceId: 'shared-model',
          agentTargetKey: buildBackendTargetKeyV2(backendTarget), modelId: 'brokered-codex', deliveryMode: 'brokered', expectedResourceRevision: 3 } as const;
        const metadata = createTestMetadata({ path: directory, machineId, flavor: 'codex' });
        const restrictedSessionRuntime = buildRestrictedSessionRuntime({
          sessionId, binding: { machineId, accountId: requester, serverIdentityId: serverId },
          projection: { serverId, serverHttpBaseUrl: serverUrl }, machineBearer: hostToken,
          proof, detailProof: { ...proof, [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'detail-proof' },
        });
        const { filePath } = await createSessionAttachFile({ happySessionId: sessionId, payload: {
          v: 2, encryptionMode: 'plain', restrictedSessionRuntime,
          snapshot: { metadataLayoutVersion: 1, metadata: { v: 1, machineId, path: directory },
            metadataVersion: 1, agentState: null, agentStateVersion: 1 },
        } });
        const session = await createBaseSessionForAttach({ existingSessionId: sessionId, metadata,
          sessionAttachFilePath: filePath, state: { controlledByUser: false } });
        const principal = readRestrictedSessionLaunchPrincipal(session, hostToken);
        const socket = createApiSessionSocketStub();
        const parent = new ApiSessionClient(principal.token, session, {
          metadataAuthority: { kind: 'shared_editor' },
          runtimePrincipalAccountId: principal.runtimePrincipalAccountId,
          getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
            features: FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: serverId } } }) }),
          transport: { serverId, serverUrl,
            createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
        });
        const runtimeSession = applyRunnerMcpSessionContext(parent, { getBackendTarget: () => backendTarget });
        // The Agent's applied selection reports the binding its own Session is already running on.
        let appliedSelection: ExecutionRunAppliedParentSelection = { status: 'applied', backendTarget, modelId: model.modelId,
          teamCredentialModel: model, connectedServices: null, permissionMode: 'read-only' };
        const controls = { readAppliedChildSelection: async () => appliedSelection };
        parent.setSessionRuntimeControls(controls);
        const rpc = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId,
          encryptionMode: 'plain', logger: () => {}, authorizeRequest: createSessionRpcAuthorization({
            sessionId, localMachineId: machineId, serverUrl, isClosed: () => false, readHomeServerIdentityId: () => serverId,
          }) });
        const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
        const registration = registerSessionClientRuntimeHandlers({
          rpcHandlerManager: rpc, ...principal, serverId, serverUrl, localMachineId: machineId, readOwnerAccountCredentials: async () => null,
          metadataPath: metadata.path, metadata, sessionId, getSessionMetadata: () => metadata, session: runtimeSession, sessionRuntimeControls: controls,
          enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
          enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
          sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
          getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
          persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
        });
        try {
          const start = ExecutionRunStartRequestSchema.parse({ intent: 'delegate', backendTarget,
            instructions: 'Delegate with the Session’s model.', permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' });
          const run = (requestedStart: typeof start, sessionOwner = true) => rpc.handleRequest({
            method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1}`,
            params: { runId: null, resume: false, start: requestedStart }, callerAuthority: 'present_user',
            authorization: { kind: 'session.write', sessionId, ...(sessionOwner ? { authority: 'sessionOwner' } : {}) },
          }, undefined, 'authenticated_home_socket');
          const unavailable = { ok: false, errorCode: 'requester_account_material_unavailable',
            failureCause: { phase: 'execution_authorization', nativeErrorReason: 'session_runs_without_requester_sign_in' },
            details: { executionRunStart: { runCreation: 'noRunCreated' } } };
          // The Run must get as far as the native Agent contribution boundary in this fixture.
          const inherited = await run(start);
          expect(inherited).toMatchObject({ ok: false, errorCode: 'execution_run_contribution_snapshot_unavailable' });
          expect(await run({ ...start, childSelection: 'agentDefault' })).toMatchObject(unavailable);
          expect(await run(start, false)).toMatchObject(unavailable);

          const mismatchedSelection = await run({ ...start, teamCredentialModel: { ...model, resourceId: 'other-model' } });
          const failureCause = { phase: 'provider.model_projection', errorClass: 'Error',
            errorCode: 'provider_model_not_found', httpStatus: null } as const;
          appliedSelection = { status: 'unavailable', failureCause };
          const unavailableSelection = await run(start);
          const details = { executionRunStart: { v: 1, runCreation: 'noRunCreated' } };
          expect([mismatchedSelection, unavailableSelection]).toMatchObject([
            { ok: false, errorCode: 'execution_run_selection_mismatch', details },
            { ok: false, errorCode: 'execution_run_parent_selection_unavailable', failureCause, details },
          ]);
        } finally {
          await registration.dispose();
          await parent.close();
        }
      } finally {
        vi.unstubAllEnvs();
        reloadConfiguration();
      }
    });
  });

  it('admits a signed Workflow Role write through a native root Session prepared Account context', async () => {
    await withNativeRootSession(async ({ rpc, owner, credentials, mutations, settingsReads, sessionId, serverId, machineId, directory }) => {
      const input = { sessionId, roleId: 'builder' };
      const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: 'workflow-root-role-write',
        target: { kind: 'session', sessionId }, input });
      // Home's signature/relay verification is the external authentication
      // boundary, matching the signed Workflow packets delivered to a runner.
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-workflow-role',
        binding: { accountId: 'workflow-root-role-owner', custodianAccountId: 'workflow-root-role-owner',
          authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain', serverIdentityId: serverId,
          machineId, installationId: 'installed-root-runner', actionId: 'session.role.set',
          requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          target: envelope.target, workflowActionOrigin: { runId: 'workflow-root-run', requestId: envelope.requestId,
            sessionAuthority: { authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
              runDepth: 0, runOriginSessionId: sessionId, directory, workspaceWrites: 'allow' } } } });
      const result = await rpc.handleRequest({ method: `${sessionId}:session.role.set`, params: input,
        callerAuthority: 'account_automation', callerInputAuthorization: authorization });
      expect(owner.requests.filter(request => request.method === 'GET' && request.path === '/v2/account/settings')).toHaveLength(settingsReads);
      expect(result).toEqual({ updated: true });
      expect(owner.requests).toContainEqual({ method: 'GET', path: AUTOMATION_ACTION_INDEX_HTTP_PATH_V1,
        authorization: `Bearer ${credentials.token}` });
      expect(mutations).toContainEqual(expect.objectContaining({ sessionId, fieldId: 'intent.role',
        op: { kind: 'set', value: 'builder' } }));
    });
  });
  it('prepares a Role for a Run started from outside while the Session has no Turn', async () => {
    vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
    for (const workDepth of [4, 0]) await withNativeRootSession(async ({ rpc, sessionId, serverId, machineId, directory }) => {
      // Home's relay of a verified start is the external boundary: it forwards the signed root and a token's captured limits.
      const start = async (input: Readonly<{ roleId?: string; permissionMode?: string }>, binding?: Readonly<{ grant: CallerInputConstraintsV1; sessionActionOrigin?: SessionActionRpcOriginV1 }>,
        localActionContext?: RpcLocalActionContext) => {
        const params = ExecutionRunStartRequestSchema.parse({ intent: 'delegate', roleId: 'scout', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions: 'Look around.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', ...input });
        const admitted = { callerAuthority: 'account_automation' as const,
          ...(binding?.sessionActionOrigin ? { sessionActionOrigin: binding.sessionActionOrigin } : {}),
          ...(binding ? { callerInputConstraints: { models: binding.grant.models, permissionModes: binding.grant.permissionModes }, callerInputAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-token-run', binding: {
            accountId: 'workflow-root-role-owner', custodianAccountId: 'workflow-root-role-owner', accountEncryptionMode: 'plain', serverIdentityId: serverId,
            machineId, installationId: 'installed-root-runner', actionId: 'execution.run.start', requestId: 'token-run', requestEnvelopeDigest: 'a'.repeat(43),
            target: { kind: 'machine', machineId }, ...binding } }) } : {}) };
        return localActionContext ? await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, params, { localActionContext, rpcContext: admitted })
          : await rpc.handleRequest({ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`, params, ...admitted });
      };
      const token = { principalId: 'workflow-root-role-owner', credentialId: 'api-credential', grant: API_TOKEN_FULL_GRANT_V1 };
      // A Session at the Account's configured depth limit starts no further work, whoever asks.
      if (workDepth === 4) return expect(await start({}, token)).toMatchObject({ ok: false, errorCode: 'work_depth_exceeded' });
      const agent = { ...token, sessionActionSource: { machineId, installationId: 'installed-root-runner' },
        sessionActionOrigin: { v: 1, sourceTurnId: 'ended-turn', requestId: 'token-run', callerPermissionMode: 'default', caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } } } as const;
      const workflow = { ...token, workflowActionOrigin: { runId: 'workflow-run', requestId: 'token-run', sessionAuthority: {
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' }, runDepth: 0, runOriginSessionId: sessionId, directory, workspaceWrites: 'allow' } } };
      const refusedPreparation = (code: string) => ({ ok: false, errorCode: 'target_unavailable',
        details: { executionRunStart: { runCreation: 'noRunCreated', refusal: { code, phase: 'agent_start_context' } } } });
      // Past Role preparation the start reaches the Run host, which has no installed Agents here.
      expect(await start({}, token)).toMatchObject({ ok: false, errorCode: 'execution_run_contribution_snapshot_unavailable' });
      // A plugin's page that the person pressed starts its Role the same way, from the same signed root.
      const plugin = { surface: 'plugin', actionCaller: { kind: 'plugin', pluginId: 'happier.triage', contributionLocalId: 'sessions/start-pull-request-review-v1' } } as const;
      expect(await start({}, token, plugin)).toMatchObject({ ok: false, errorCode: 'execution_run_contribution_snapshot_unavailable' });
      expect(await start({ permissionMode: 'yolo' }, token, plugin)).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
      expect(await start({}, undefined, plugin)).toMatchObject(refusedPreparation('caller_depth_unavailable'));
      // A start its own Session or a Workflow caused still names its Turn, and so does one without a signed root.
      expect(await start({})).toMatchObject(refusedPreparation('caller_depth_unavailable'));
      expect(await start({}, agent)).toMatchObject(refusedPreparation('agent_start_context_unavailable'));
      expect(await start({}, workflow)).toMatchObject(refusedPreparation('agent_start_context_unavailable'));
      // The token's own limits, the Session's mode and the Role's start kind go on deciding.
      const readOnly = { ...token, grant: { ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['read-only' as const] } };
      expect(await start({ roleId: 'planner', permissionMode: 'workspace_write' }, readOnly)).toMatchObject({ ok: false, errorCode: 'permission_mode_not_granted' });
      expect(await start({ roleId: 'planner', permissionMode: 'yolo' }, readOnly)).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
      expect(await start({ roleId: 'planner', permissionMode: 'workspace_write' }, token)).toMatchObject({ ok: false, errorCode: 'execution_run_contribution_snapshot_unavailable' });
      expect(await start({}, { ...token, grant: { ...API_TOKEN_FULL_GRANT_V1,
        models: [{ agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'other' }] } }))
        .toMatchObject({ ok: false, errorCode: 'model_not_granted' });
      expect(await start({ permissionMode: 'yolo' }, token)).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
      expect(await start({ roleId: 'builder' }, token)).toMatchObject({ ok: false, errorCode: 'role_runs_as_mismatch' });
    }, { permissionMode: 'safe-yolo', permissionModeUpdatedAt: 1 },
    { workDepth, workDepthLimit: 4, roleOverrides: { planner: { roleId: 'planner', runsAs: { kind: 'background_run', intent: 'delegate' }, workspaceWrites: 'allow' } } });
  });
  it.each([false, true])('sets a live Session role without borrowing the focused Account catalog (requester Home: %s)', async (requesterHome) => {
    const diagnostics = vi.spyOn(logger, 'infoFile');
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'auto');
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_TTL_MS', '0');
    let ownerCurrent = true;
    const focusedCredentials = { token: accountToken('role-focused-account'), encryption: null } as const;
    const owner = await home(11, { schemaVersion: 6, workDepthLimit: 4 }, true);
    const ownerCredentials = { token: accountToken('role-owner-account'), encryption: null,
      ...(requesterHome ? { requesterSessionCredentialScope: {
        serverId: 'role-owner-home', serverHttpBaseUrl: owner.url,
      } } : {}) } as const;
    const focusedSettings = { schemaVersion: 6, workDepthLimit: 0 };
    const focused = await home(99, focusedSettings);
    await withTempDir('happier-session-role-owner-', async directory => {
      await runWithServerHttpBaseUrl(focused.url, async () => {
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse(focusedSettings), rawSettings: focusedSettings,
          settingsVersion: 99, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(focusedCredentials),
          promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
        const incumbent = getActiveAccountSettingsSnapshot();
        const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
        const sessionId = 'role-owner-session';
        const metadata = createTestMetadata({ path: directory, machineId: 'role-owner-machine' });
        const socket = createApiSessionSocketStub();
        const parent = new ApiSessionClient(ownerCredentials.token, createPlainSessionFixture({ id: sessionId, metadata }), {
          metadataAuthority: { kind: 'owner', credentials: ownerCredentials },
          transport: { serverId: 'role-owner-home', serverUrl: owner.url,
            // Socket.IO is the external transport boundary; the Session and Role registration remain real.
            createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
        });
        const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
        const queued: RegisteredSessionStateFieldMutationV1[] = [];
        const unexpectedWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
        // An explicitly empty plugin fixture, projected by the real registry;
        // Role source resolution stays real and does not discover unrelated bundled Agent manifests.
        const pluginRegistry = createResolvedContributionRegistry({});
        const registration = registerSessionClientRuntimeHandlers({
          rpcHandlerManager: rpc, token: ownerCredentials.token, serverId: 'role-owner-home', serverUrl: owner.url,
          readOwnerAccountCredentials: async () => ownerCurrent ? ownerCredentials : null,
          readRoleSources: createRoleSourceReader({ accountId: 'role-owner-account',
            artifactStore: createCredentialedAccountArtifactStore(ownerCredentials),
            readPluginRoles: () => readPluginRoleSources(pluginRegistry),
            readRawAccountSettings: async () => {
              const context = await bootstrapAccountSettingsContext({ credentials: ownerCredentials,
                mode: 'blocking', publication: 'invocation', honorAccountSettingsModeEnv: false });
              if (!context.rawSettings) throw new Error('Missing loopback owner Settings');
              return context.rawSettings;
            },
          }),
          metadataPath: directory, metadata, sessionId, getSessionMetadata: () => metadata,
          session: parent,
          enqueueRegisteredSessionStateFieldMutation: async mutation => { queued.push(mutation); },
          enqueueSessionUserMessage: unexpectedWrite, enqueueUserTextMessageCommitted: unexpectedWrite,
          enqueueAgentMessageCommitted: unexpectedWrite, enqueueVoiceAgentTranscriptTurnCommitted: unexpectedWrite,
          sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
          getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
          persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
        });
        try {
          const result = await rpc.handleRequest({ method: `${sessionId}:session.role.set`,
            params: { sessionId, roleId: 'builder' }, callerAuthority: 'present_user' });
          expect(result).toEqual({ updated: true });
          expect(queued).toEqual([expect.objectContaining({ sessionId, fieldId: 'intent.role', op: { kind: 'set', value: 'builder' } })]);
          expect(focused.requests).toEqual([]);
          expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
          expect(getActiveAccountSettingsSnapshotLifetimeToken()).toBe(lifetime);
          let nativeWorkspaceWrites: 'allow' | 'ask' | 'deny' = 'allow';
          const runtimeSession = applyRunnerMcpSessionContext(parent, {
            prepareWorkspaceWritesPolicy: createWorkspaceWritesPolicyPreparation({
              // Native Agent configuration is the external boundary installed after Session RPC registration.
              update: async workspaceWrites => {
                nativeWorkspaceWrites = workspaceWrites;
                return { status: 'applied', timing: 'current_window' };
              },
            }),
          });
          const tightened = await rpc.handleRequest({ method: `${sessionId}:session.role.set`,
            params: { sessionId, roleId: 'scout' }, callerAuthority: 'present_user' });
          expect(tightened).toEqual({ updated: true });
          expect(RoleActionOutputSchemasV1['session.role.set'].parse(tightened)).toEqual({ updated: true });
          expect(nativeWorkspaceWrites).toBe('deny');
          expect(queued.at(-1)).toMatchObject({ sessionId, fieldId: 'intent.role', op: { kind: 'set', value: 'scout' } });
          runtimeSession.prepareWorkspaceWritesPolicy = undefined;
          const missingRuntime = await rpc.handleRequest({ method: `${sessionId}:session.role.set`,
            params: { sessionId, roleId: 'scout' }, callerAuthority: 'present_user' });
          expect(missingRuntime).toMatchObject({ ok: false, errorCode: 'role_policy_unenforceable' });
          expect(queued).toHaveLength(2);
          const unavailableRole = await rpc.handleRequest({ method: `${sessionId}:session.role.set`,
            params: { sessionId, roleId: 'missing-role' }, callerAuthority: 'present_user' });
          expect(unavailableRole).toEqual({ ok: false, errorCode: 'role_target_unavailable',
            error: 'role_target_unavailable' });
          expect(queued).toHaveLength(2);
          ownerCurrent = false;
          const retired = await rpc.handleRequest({ method: `${sessionId}:session.role.set`,
            params: { sessionId, roleId: 'scout' }, callerAuthority: 'present_user' });
          expect(retired).toEqual({ ok: false, errorCode: 'account_role_overrides_unavailable',
            error: 'account_role_overrides_unavailable' });
          expect(diagnostics.mock.calls.filter(([message]) => message === '[Session] Role Action refused')).toContainEqual([
            '[Session] Role Action refused', { originalCode: 'account_role_overrides_unavailable', reason: 'credentials-unavailable', contextSource: 'account_lifetime' },
          ]);
          expect(queued).toHaveLength(2);
          expect(focused.requests).toEqual([]);
          expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
        } finally { await registration.dispose(); await parent.close(); }
      });
    });
  });
  it('admits detached Run policy from the authenticated daemon Account without borrowing focused Settings', async () => {
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'auto');
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_TTL_MS', '0');
    vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
    vi.stubEnv('HAPPIER_BUILD_FEATURES_ALLOW', 'execution.runs');
    vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', '');
    const ownerCredentials = { token: accountToken('daemon-owner-account'), encryption: null } as const;
    const focusedCredentials = { token: accountToken('unrelated-focused-account'), encryption: null } as const;
    const owner = await home(11, { schemaVersion: 6,
      actionsSettingsV1: { v: 1, actions: { 'execution.run.start': { enabled: false } } } });
    const focused = await home(99, { schemaVersion: 6,
      actionsSettingsV1: { v: 1, actions: { 'execution.run.start': { enabled: true } } } });
    const ownerServerId = configuration.activeServerId;
    let credentialsCurrent = true;
    // This is the qualified on-disk credential boundary, not an alternate Account owner.
    vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockImplementation(async serverId =>
      serverId === ownerServerId && credentialsCurrent ? ownerCredentials : null);
    await runWithServerHttpBaseUrl(owner.url, async () => {
      const client = new ApiMachineClient(ownerCredentials.token, { id: 'daemon-owner-machine', encryptionMode: 'plain',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
      const registration = client.setRPCHandlers({
        spawnSession: async () => { throw new Error('Unexpected Session spawn'); },
        stopSession: async () => { throw new Error('Unexpected Session stop'); },
        requestShutdown: () => { throw new Error('Unexpected daemon shutdown'); },
      });
      const rpc: unknown = Reflect.get(client, 'rpcHandlerManager');
      if (!(rpc instanceof RpcHandlerManager)) throw new Error('Missing machine RPC owner');
      try {
        await runWithServerHttpBaseUrl(focused.url, async () => {
          setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
            settingsVersion: 99, loadedAtMs: 1, settingsSecretsReadKeys: [],
            scopeKey: resolveAccountSettingsScopeKey(focusedCredentials),
            acpCatalog: { status: 'ready', revision: 99, record: { v: 1, definitions: [] } } });
          const incumbent = getActiveAccountSettingsSnapshot();
          const incumbentLifetime = getActiveAccountSettingsSnapshotLifetimeToken();
          const request = ExecutionRunStartRequestSchema.parse({
            intent: 'plan', backendTarget: { kind: 'backend', backendId: 'not-installed-owner-agent',
              configuredBackendId: 'not-installed-owner-agent', sourceKind: 'configured' },
            instructions: 'Read the project and return a plan.', permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
          });
          // Trusted daemon-local dispatch enters the same registered Action owner;
          // a wire Machine call additionally requires Home machine admission.
          const result = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, request,
            { verifiedPeerAuthority: 'account_automation' });
          expect(result).toMatchObject({ ok: false, errorCode: 'action_disabled' });
          expect(owner.requests).toEqual(expect.arrayContaining([{ method: 'GET', path: '/v2/account/settings',
            authorization: `Bearer ${ownerCredentials.token}`, settingsResponse: owner.settingsResponse }]));
          expect(focused.requests).toEqual([]);
          expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
          expect(getActiveAccountSettingsSnapshotLifetimeToken()).toBe(incumbentLifetime);
          credentialsCurrent = false;
          const ownerRequestCount = owner.requests.length;
          await expect(rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, request,
            { verifiedPeerAuthority: 'account_automation' })).resolves.toMatchObject({ ok: false,
              errorCode: 'provider_authorization_changed', details: { executionRunStart: { runCreation: 'noRunCreated' } } });
          expect(owner.requests).toHaveLength(ownerRequestCount);
          expect(focused.requests).toEqual([]);
        });
      } finally {
        await registration.dispose();
        await client.shutdown();
      }
    });
  });

  it.each([false, true])('reads the captured owner Home and its policy for a public plan start without publishing into the focused Account (disabled=%s)', async disabled => {
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'auto');
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_TTL_MS', '0');
    vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
    vi.stubEnv('HAPPIER_BUILD_FEATURES_ALLOW', 'execution.runs');
    vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', '');
    expect(resolveCliFeatureDecision({ featureId: 'execution.runs', env: process.env }).state).toBe('enabled');
    const ownerCredentials = { token: accountToken('session-owner-account'), encryption: null } as const;
    const focusedCredentials = { token: accountToken('unrelated-focused-account'), encryption: null } as const;
    expect(readAccountIdFromToken(ownerCredentials.token)).toBe('session-owner-account');
    expect(readAccountIdFromToken(focusedCredentials.token)).toBe('unrelated-focused-account');
    const owner = await home(11, { schemaVersion: 6, mcpServersStrictMode: true,
      actionsSettingsV1: { v: 1, actions: { 'execution.run.start': { enabled: !disabled } } } });
    if (owner.settingsResponse.content?.t !== 'plain') throw new Error('Expected plain owner Settings');
    expect(accountSettingsParse(owner.settingsResponse.content.v).actionsSettingsV1.actions['execution.run.start']?.enabled).toBe(!disabled);
    const focused = await home(99, { schemaVersion: 6, mcpServersStrictMode: false });
    await withTempDir('happier-session-owner-home-', async directory => {
      await runWithServerHttpBaseUrl(focused.url, async () => {
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({ mcpServersStrictMode: false }),
          rawSettings: { mcpServersStrictMode: false }, settingsVersion: 99, loadedAtMs: 1, settingsSecretsReadKeys: [],
          scopeKey: resolveAccountSettingsScopeKey(focusedCredentials),
          acpCatalog: { status: 'ready', revision: 99, record: { v: 1, definitions: [] } } });
        const incumbent = getActiveAccountSettingsSnapshot();
        const incumbentLifetime = getActiveAccountSettingsSnapshotLifetimeToken();
        const sessionId = 'foreign-home-session';
        const metadata = createTestMetadata({ path: directory, machineId: 'session-machine' });
        const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
        // These are the Session's durable transcript/network ports, not replacements
        // for its Settings getter, RPC dispatcher, engine registry or catalog services.
        const unexpectedTranscriptWrite = async (): Promise<never> => { throw new Error('Unexpected transcript write'); };
        const registration = registerSessionClientRuntimeHandlers({
          rpcHandlerManager: rpc, token: ownerCredentials.token,
          serverId: 'session-owner-home', serverUrl: owner.url,
          readOwnerAccountCredentials: async () => ownerCredentials,
          metadataPath: directory, metadata, sessionId, getSessionMetadata: () => metadata,
          enqueueSessionUserMessage: unexpectedTranscriptWrite,
          enqueueUserTextMessageCommitted: unexpectedTranscriptWrite,
          enqueueAgentMessageCommitted: unexpectedTranscriptWrite,
          enqueueVoiceAgentTranscriptTurnCommitted: unexpectedTranscriptWrite,
          sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
          getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
          persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
        });
        try {
          expect(rpc.hasHandler(SESSION_RPC_METHODS.EXECUTION_RUN_START)).toBe(true);
          const request = ExecutionRunStartRequestSchema.parse({
            intent: 'plan', backendTarget: { kind: 'backend', backendId: 'not-installed-owner-agent',
              configuredBackendId: 'not-installed-owner-agent', sourceKind: 'configured' },
            instructions: 'Read the project and return a plan.', permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
          });
          // The transported request supplies no private Action context or Settings.
          // The real handler reads its owner before the later unavailable runtime refuses.
          const result: unknown = await rpc.handleRequest({
            method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`, params: request,
            callerAuthority: 'account_automation',
          });
          // Observe the actual boundary response rather than guessing a delay
          // or accepting a missing owner-route witness.
          const expectedErrorCode = disabled ? 'action_disabled' : 'execution_run_contribution_snapshot_unavailable';
          expect(result).toMatchObject({ ok: false, errorCode: expectedErrorCode });
          await Promise.race([owner.settingsRead, focused.settingsRead]);
          expect({ result, ownerRequests: owner.requests, focusedRequests: focused.requests,
            focusedSnapshotUnchanged: getActiveAccountSettingsSnapshot() === incumbent,
            focusedLifetimeUnchanged: getActiveAccountSettingsSnapshotLifetimeToken() === incumbentLifetime,
          }).toMatchObject({
            result: { ok: false, errorCode: expectedErrorCode },
            ownerRequests: expect.arrayContaining([{ method: 'GET', path: '/v2/account/settings',
              authorization: `Bearer ${ownerCredentials.token}`, settingsResponse: owner.settingsResponse }]),
            focusedRequests: [], focusedSnapshotUnchanged: true, focusedLifetimeUnchanged: true,
          });
          expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(99);
        } finally { await registration.dispose(); }
      });
    });
  });
});
