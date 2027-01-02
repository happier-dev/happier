import { z } from 'zod';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { PrivateLabelReadV1Schema } from '@happier-dev/protocol/crypto/privateLabelV1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import axios, { AxiosHeaders } from 'axios';
import fastify from 'fastify';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { StoredTargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { ArtifactBodyEnvelopeV1StoredSchema, ArtifactJsonCreateHttpInputV1Schema, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { REVIEW_ARTIFACT_KIND_V1, ReviewArtifactHeaderV1Schema, openReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { PluginAccountStorageMutationRequestV1Schema, PluginAccountStorageMutationResponseV1Schema } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/triage-protocol/v1';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentEnvironmentGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import * as cliActionExecutorFromCredentialsModule from '@/session/actions/createCliActionExecutorFromCredentials';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createDaemonExternalActionContributedApprovalReplay } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { API_TOKEN_FULL_GRANT_V1, ExecutionRunStartResponseSchema, WorkflowActionOutputSchemasV1, freezeActionCompletionContractV1, getActionSpec,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1, openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1,
  type AccountApiTokensListActionOutputV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { ManagedListInputV1Schema, ManagedListOutputV1Schema, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES, RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import type { Socket } from 'socket.io';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { configuration, reloadConfiguration } from '@/configuration';
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture, createSessionRecordFixture, createCompactSessionListRowFixture } from '@/testkit/backends/sessionFixtures';
import { buildSessionCreationCorrespondence } from '@/session/shared/sessionCreationCorrespondence';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionMessageReplyCapabilityV1Schema, SessionMessageReplyReadResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';
import { WorkflowRuntimeInterruption } from './coordinator';
import { observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import { SessionActivityChangedResponseSchema } from '@/daemon/sessions/sessionActivityChangedContract';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { tmpdir } from 'node:os';
import nacl from 'tweetnacl';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { AccountSettingsSchema, ResolvedRoleV1Schema, FeaturesResponseSchema, ManagedMachineV1Schema, ExternalActionExecutionAuthorizationRequestV1Schema,
  computeExternalActionRequestEnvelopeDigestV1, ExternalActionExecutionAuthorizationV1Schema, StrictJsonValueSchema, zodSchemaToJsonSchemaObject } from '@happier-dev/protocol';
import { writeStoredCredentialsForServerId, writeDaemonState } from '@/persistence';
import { createDaemonManagedMachineActionAdapter } from '@/daemon/startup/managedMachineActionAdapter';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createExecutionRunLiveWorkProducer } from '@/daemon/executionRunRegistry';
import { createLiveWorkProducerGroup, createManagedActivityInventory, type LiveWorkProducerV1 } from '@/daemon/lifecycle/managedActivity';
import { projectMachineWorkSummary } from '@/daemon/machines/machineWorkSummary';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { fixture as nativeFixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { commitActivePromptLibraryCatalog, getActiveAccountSettingsSnapshotLifetimeToken,
  resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { loadPromptLibraryCatalogV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowsListResponseV1Schema,
  sealProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { readAccountLaunchProfiles } from '@/settings/profiles/readProfilesFromAccountSettings';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { NOTIFICATION_CHANNELS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowsListResponseV1Schema, sealPromptLibraryContentV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { publishSessionControlsMetadataBestEffort } from '@/agent/runtime/controls/publishSessionControlsMetadataBestEffort';
import type { Metadata } from '@/api/types';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import { QualifiedConnectedAccountGroupRefSchema, QualifiedConnectedAccountGroupResponseV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { join, resolve } from 'node:path';
import { logger } from '@/ui/logger';
import { createProductionWorkflowConversationOwner } from './sessionStepExecutor';
import { materializeWorkflowAcceptedSnapshotV1, readWorkflowAcceptedAgentStartLeavesV1,
  readWorkflowRunLeafStartRequestV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { createServer } from 'node:http';
import { ApiMachineClient } from '@/api/apiMachine';
import { createInstalledProjectAgentLaunchFixture } from '@/daemon/testkit/installedProjectAgentLaunchFixture';
import { invalidateCliSnapshots } from '@/capabilities/snapshots/cliSnapshot';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import type { RpcRequest } from '@/api/rpc/types';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { AgentRuntime, AgentExecutionRunConversationEventV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { createWorkflowRunMachineTransport, WORKFLOW_REQUESTER_UNAVAILABLE_MESSAGE } from './workflowMachineTransport';
import { createMachineAccessReadFixture } from './machineAccessRead.testkit';
import { retainWorkflowRequesterCredentials } from './requesterCustody';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { ConnectedServiceRunMaterializeRequestSchema, ConnectedServiceRunMaterializeSuccessResponseSchema,
  ConnectedServiceRunReleaseRequestSchema, ConnectedServiceRunGenerationCurrentRequestSchema } from '@/daemon/connectedServices/runs/materializeContract';
import { removeTestServerProfile, seedTestServerProfile } from '@/testkit/serverProfiles';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createWorkflowActionContextResolver } from './workflowActionContext';
import { createCredentialedWorkflowMaterializationHostV1 } from '@/session/actions/workflowMaterializationHost';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { createWorkflowRunStorageClient, WORKFLOW_RUN_STORAGE_HTTP_PATH } from './workflowRunStorageClient';
import { resolveAutomationWorkerAccountEncryption } from '@/plugins/runtime/automations/automationAccountCurrentness';
import { admitActionAgentStartV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { prepareWorkflowApprovedOperation } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WorkflowRunSummaryV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { ListAccountSessionFollowsResponseV1Schema, SESSION_FOLLOW_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/api';

// Physical daemon HTTP binding is an OS boundary; the startup/ingress composition stays real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async () => ({ port: 44322, stop: async () => {} }) }));

const mocks = vi.hoisted(() => ({
  fetchSessionById: vi.fn(),
  lookupSessionsByTags: vi.fn<typeof import('@/session/transport/http/sessionsHttp')['lookupSessionsByTags']>(),
  answerCurrentness: vi.fn(),
  callSessionRpc: vi.fn(),
  io: vi.fn(),
}));

// HTTP responses are the system boundary; resolution, opening and owner
// metadata projection beneath these adapters remain real.
vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionById: mocks.fetchSessionById,
  lookupSessionsByTags: mocks.lookupSessionsByTags,
}));
vi.mock('@/api/client/credentialAxios', async (importOriginal) => {
  const { answerAccountEncryptionCurrentness } = await import('@/testkit/http/accountEncryptionCurrentnessHome');
  return answerAccountEncryptionCurrentness(
    await importOriginal<typeof import('@/api/client/credentialAxios')>(), mocks.answerCurrentness);
});
vi.mock('@/session/transport/rpc/sessionRpc', () => ({ callSessionRpc: mocks.callSessionRpc }));
vi.mock('socket.io-client', () => ({ io: mocks.io }));

import {
  createWorkflowAcceptedAuthorizationCurrentness,
  createCredentialedWorkflowAcceptedAuthorizationCurrentness,
  createWorkflowInvocationRecoveryObserver,
  resolveWorkflowSessionConversation,
  withdrawWorkflowOriginSessionInput,
  cancelDispatchedWorkflowOriginSessionInput,
  createProductionDaemonWorkflowRuntime,
} from './daemonRuntime';

// The daemon's singleton controller has one process lifetime, shared by the
// production-composition cases in this file; shutdown is terminal.
afterAll(async () => { await pluginReloadController.shutdown(); });

it.each(['manual', 'person-started', 'person-started-machine-placed', 'scheduled', 'guest', 'missing-app', 'policy-disabled', 'client-placed', 'machine-placed', 'account-ask', 'account-ask-declined', 'account-ask-guest', 'account-ask-restart', 'account-ask-wrapped', 'account-ask-direct-admission'] as const)('resolves a %s Action step through the production Workflow daemon without a Session', async scenario => {
  const isGuest = scenario === 'guest' || scenario === 'account-ask-guest';
  const isClient = scenario === 'client-placed';
  const isPersonStarted = scenario === 'person-started' || scenario === 'person-started-machine-placed';
  const isMachine = scenario === 'machine-placed' || scenario === 'person-started-machine-placed';
  const restarts = scenario === 'account-ask-restart';
  const wrapsAction = scenario === 'account-ask-wrapped';
  const startsDirectly = scenario === 'account-ask-direct-admission';
  const asks = startsDirectly || wrapsAction || restarts || scenario === 'account-ask' || scenario === 'account-ask-declined' || scenario === 'account-ask-guest';
  const declines = scenario === 'account-ask-declined';
  const ownerId = 'workflow-account-plugin-owner';
  const accountId = isGuest ? 'workflow-account-plugin-guest' : ownerId;
  const machineId = 'shared-machine';
  const runId = 'ba043ea1-8cbb-43bc-803d-462cefacb60b';
  const serverId = 'srv_workflow_account_plugin';
  const home = 'http://workflow-account-plugin.test';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    encryption: null, credentialProvenance: 'stored_session' as const };
  const workspaceRuntime = await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: () =>
    resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }) });
  await workspaceRuntime.release();
  const machinePluginId = 'acme.workflow-machine-placement';
  const machineActionLocalId = 'echo';
  if (isMachine) {
    const machinePlugin = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
        serverUrl: home, resolveCurrentMachineId: () => machineId }) },
      plugins: [{
        manifest: createPluginManifestV2Fixture({ id: machinePluginId, contributes: { actions: [{
          id: machineActionLocalId, title: 'Echo', dangerLevel: 'safe', scopes: ['global'], surfaces: ['agent', 'cli'],
          execution: { target: 'daemon' }, inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
          resultSchema: { type: 'object', properties: { key: { type: 'string' }, surface: { type: 'string' } }, required: ['key', 'surface'] },
        }] } }),
        files: { 'daemon.mjs': 'export function activate(api) { api.actions.register("echo", async input => ({ ...input, surface: "agent" })); }' },
      }] });
    onTestFinished(() => machinePlugin.dispose());
  }
  const app = fastify();
  const fixture = await import('../../../../../packages/plugin-sdk/fixtures/account-actions/src/index');
  const echoAction = { pluginId: fixture.manifest.id, localId: 'echo' };
  const features = registerAccountHomeHttp(app, { accountId, serverId,
    ...(scenario === 'policy-disabled' ? { settings: { actionsSettingsV1: ActionsSettingsV1Schema.parse({
      v: 1, actions: { [formatQualifiedPluginActionId(echoAction)]: { enabled: false } },
    }) } } : {}),
    ...(startsDirectly ? { settings: { actionsSettingsV1: ActionsSettingsV1Schema.parse({
      v: 1, approvalWaivedSurfaces: { 'workflow.run.start': ['cli'] },
    }) } } : {}),
  });
  const triage = scenario === 'guest' ? await import('../../../../../packages/plugins/triage/src/manifest') : null;
  const authored = await registerAuthoredAccountActionRelease(app, accountId, triage ? { primary: {
    manifest: triage.PLUGIN_MANIFEST,
    projectRoot: resolve(import.meta.dirname, '../../../../../packages/plugins/triage'),
    entryPath: resolve(import.meta.dirname, '../../../../../packages/plugins/triage/src/accountRuntime.ts'),
    artifactId: 'triage-account-runtime', activateExport: 'activate', manifestExport: null,
  } } : scenario === 'missing-app' ? { primary: {
    manifest: { ...fixture.manifest, contributes: { ...fixture.manifest.contributes,
      actions: fixture.manifest.contributes?.actions?.map(action => action.id === echoAction.localId
        && typeof action.execution === 'object' && action.execution !== null && 'target' in action.execution && action.execution.target === 'account'
        ? { ...action, execution: { ...action.execution, invokingUi: true,
          agentInvokingUi: { when: { op: 'eq', path: 'key', value: 'compose' } } } } : action),
    } },
    projectRoot: resolve(import.meta.dirname, '../../../../../packages/plugin-sdk/fixtures/account-actions'),
    entryPath: resolve(import.meta.dirname, '../../../../../packages/plugin-sdk/fixtures/account-actions/src/index.ts'),
    manifestExport: null,
  } } : {});
  const localId = triage ? (await import('../../../../../packages/plugins/triage/src/actions/resolveResourceProtocol')).TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1 : isClient ? 'compose' : asks ? 'write' : 'echo';
  const reference = isMachine ? { pluginId: machinePluginId, localId: machineActionLocalId }
    : { pluginId: authored.pluginId, localId };
  const actionId = formatQualifiedPluginActionId(reference);
  const input = triage ? { v: 1, resource: { kind: 'pullRequest', url: 'https://github.com/example/private/pull/17' } }
    : { key: scenario === 'missing-app' ? 'compose' : 'from-the-starter', ...(asks ? { value: 'approved content' } : {}) };
  const approvalCreated = Promise.withResolvers<string>();
  const writes: Array<ReturnType<typeof PluginAccountStorageMutationRequestV1Schema.parse>> = [];
  if (asks) {
    const accountSocket = createApiSessionSocketStub();
    bindApiSessionSocketMock(mocks.io, accountSocket);
    app.addHook('onSend', async (request, reply, payload) => {
      if (request.method !== 'POST' || reply.statusCode >= 400) return payload;
      if (request.url === '/v1/artifacts') {
        const artifact = ArtifactJsonCreateHttpInputV1Schema.parse(request.body);
        approvalCreated.resolve(artifact.id);
      } else if (request.routeOptions.url === '/v1/artifacts/:id') {
        const { id } = request.params as { id: string };
        accountSocket.trigger('update', UpdateContainerSchema.parse({
          id: 'approval-change', seq: 1, createdAt: Date.now(), body: { t: 'account-change', entityIds: [id] },
        }));
      }
      return payload;
    });
    app.get(`/v1/account/plugin-storage/${authored.pluginId}`, async () => ({ status: 'absent' }));
    app.post(`/v1/account/plugin-storage/${authored.pluginId}`, async request => {
      writes.push(PluginAccountStorageMutationRequestV1Schema.parse(request.body));
      return PluginAccountStorageMutationResponseV1Schema.parse({ status: 'updated', revision: 1 });
    });
  }
  const stepActionId = wrapsAction ? 'action.invoke' : actionId;
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{
    kind: 'action', id: 'lookup', actionId: stepActionId,
    input: Object.fromEntries(Object.entries(wrapsAction ? { action: reference, input } : input)
      .map(([key, value]) => [key, { kind: 'literal', value }])),
  }] };
  const scheduledFor = 1_800_000_000_000;
  const triggerId = 'account-step-schedule';
  const origin = scenario === 'scheduled' || isClient || scenario === 'machine-placed' ? { kind: 'automation', automationId: 'account-step-automation',
    cause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId, triggerKind: 'schedule', triggerRevision: 1,
      occurredAt: scheduledFor, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } }),
      evidence: { scheduledFor } }),
  } as const : { kind: 'direct' } as const;
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    acceptedSnapshot: WorkflowAcceptedSnapshotV1Schema.parse({ startedBy: origin.kind === 'automation' ? 'trigger' : 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null,
      frozenChildren: {}, inputs: {}, machineId, materializedLeaves: [{ sourceKey: '$root', blockId: 'lookup', kind: 'action',
        actionId: stepActionId, selection: {}, executionTarget: { kind: 'session' }, authoredWorkspace: { kind: 'inherit' }, actionInput: isPersonStarted ? input : {},
        actionContract: { inputSchema: { type: 'object' }, outputSchema: {}, ...(isPersonStarted ? { secretInputPaths: [] } : {}) },
      }], source: origin.kind === 'automation' ? { kind: 'automation', automationId: origin.automationId } : { kind: 'inline' },
      executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: tmpdir(), checkoutRootPath: tmpdir() } },
      ...(origin.kind === 'direct' ? { origin: { ...origin,
        ...(asks || isPersonStarted ? { authenticatedStarterV1: { requestRef: runId, requester: { serverId, accountId } } } : {}),
        ...(isPersonStarted ? { actionPolicy: { surface: 'cli', authority: 'present_user' } } : {}),
      } } : {}),
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    }),
  }));
  const storage = createWorkflowRunStorageTestkit({ accountId, machineId, runId, origin,
    ...(origin.kind === 'direct' && !startsDirectly ? { acceptedEnvelope } : {}),
  });
  const headers = { Authorization: `Bearer ${credentials.token}` };
  const ownerBearer = `Bearer e30.${Buffer.from(JSON.stringify({ sub: ownerId })).toString('base64url')}.signature`;
  const foreignAccountReads: string[] = [];
  let accountSelectionReads = 0;
  app.addHook('onRequest', async (request, reply) => {
    if (request.url === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read']) accountSelectionReads++;
    if (request.headers.authorization === headers.Authorization) return;
    foreignAccountReads.push(request.url);
    if (triage && request.headers.authorization === ownerBearer) return;
    await reply.code(401).send({ error: 'unauthorized' });
  });
  const sourceReads: string[] = [];
  if (triage) {
    const { PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1, PluginCollectionQueryRequestV1Schema } =
      await import('@happier-dev/protocol/plugins/data/collectionsV1');
    const { CORPUS_SOURCE_INSTANCES_COLLECTION } = await import('../../../../../packages/plugins/triage/src/corpus/collections/definitions');
    const { createHttpCollectionBoundary } = await import('@/plugins/runtime/context/accountPluginDataStorage.testkit');
    const guestSources = createHttpCollectionBoundary(CORPUS_SOURCE_INSTANCES_COLLECTION.indexes, 'plain');
    const ownerSources = createHttpCollectionBoundary(CORPUS_SOURCE_INSTANCES_COLLECTION.indexes, 'plain');
    const configured = createTriageSourceV1Fixture().configuredInstance;
    const instanceTag = 'a'.repeat(43);
    const projection = { lifecycle: 'active', configuredAtMs: 1,
      sourceQualifiedId: `${configured.instance.source.pluginId}/${configured.instance.source.localId}` };
    await ownerSources.http.post(`${home}${PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1}`, JSON.stringify({
      pluginId: authored.pluginId, collectionId: CORPUS_SOURCE_INSTANCES_COLLECTION.id,
      writerContext: { schemaVersion: CORPUS_SOURCE_INSTANCES_COLLECTION.schemaVersion, contractDigest: 'a'.repeat(43) },
      operations: [{ kind: 'put', rowId: instanceTag, expectedRevision: 'absent', expectedAbsenceEpoch: 0, projection,
        content: { t: 'plain', v: { configured, instanceTag } } }],
    }));
    expect(ownerSources.retainedRowCount()).toBe(1);
    app.post(PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1, async request => {
      const query = PluginCollectionQueryRequestV1Schema.parse(request.body);
      const isOwner = request.headers.authorization === ownerBearer;
      sourceReads.push(`${isOwner ? 'owner' : 'guest'}:${query.collectionId}`);
      return (await (isOwner ? ownerSources : guestSources).http.post(
        `${home}${PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1}`, JSON.stringify(request.body),
      )).data;
    });
  }
  app.get(PROMPT_LIBRARY_ROWS_ROUTE_V1, async () => ({ status: 'listed', rows: [{ key: 'role-overrides', revision: 1,
    content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } }] }));
  app.post('/v3/automations/runs/workflow-storage', async (request, reply) => {
    try {
      return await storage.execute(request.body as WorkflowRunStorageTestkitOperation);
    } catch (error) {
      if (error instanceof Error && 'response' in error && error.response
        && typeof error.response === 'object' && 'status' in error.response && error.response.status === 404) {
        return reply.code(404).send({ error: 'run_not_found' });
      }
      throw error;
    }
  });
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: home });
  const serverFeatures = startsDirectly ? FeaturesResponseSchema.parse({ ...features,
    features: { ...features.features, automations: { enabled: true }, workflows: { enabled: true } },
  }) : features;
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(serverFeatures));
  mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
  try {
    await runWithServerHttpBaseUrl(home, async () => {
      const snapshot = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false });
      if (!snapshot.scopeKey) throw new Error('Missing starter Account settings');
      const catalog = await loadPromptLibraryCatalogV1({ mode: 'plain', material: null, readRows: async () =>
        PromptLibraryRowsListResponseV1Schema.parse((await axios.get(`${home}${PROMPT_LIBRARY_ROWS_ROUTE_V1}`,
          { headers })).data) });
      expect(commitActivePromptLibraryCatalog({ scopeKey: snapshot.scopeKey,
        lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), catalog })).toBe(true);
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
        credentials, snapshot, serverHttpBaseUrl: home, isCurrent: async () => true,
        ...(isGuest ? { machineAdmission: { actorAccountId: accountId, custodianAccountId: ownerId,
          role: 'use' } } : {}),
      });
      if (startsDirectly) {
        const executor = createCliActionExecutor({
          token: credentials.token, credentials, savedSecretOperationContext, serverId, serverIdentityId: serverId,
          serverHttpBaseUrl: home, resolveServerFeaturesSnapshot: () => ({
            status: 'ready', provenance: 'authenticated', features: serverFeatures,
          }),
          runtimeActionMachineId: machineId, sessionId: 'cli-global', mode: 'plain', ctx: null,
          pluginActionExecutionOwner: 'current_process', accountPluginActions: true,
          machineActionDirectTargetTransport: { machineId, invoke: async method => {
            expect(method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
            return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
              protocolVersion: 1, projection: { v: 2, generation: 1 },
            });
          } },
        });
        const result = await executor.execute('workflow.run.start', { runId, source: { kind: 'inline', definition } }, {
          surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
          externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: tmpdir() } },
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created' } });
        expect(writes).toEqual([]);
        return;
      }
      const unavailable = async (): Promise<never> => { throw new Error('Account step must not dispatch a Machine effect'); };
      let describeOwnMachine: (method: string) => Promise<unknown> = unavailable;
      if (origin.kind === 'automation') {
        const contributionKey = buildQualifiedPluginContributionKey(reference);
        const machineRoster = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
          protocolVersion: 1, projection: { v: 2, generation: 1, ...(isClient ? { actionsById: {
            [contributionKey]: { id: contributionKey, pluginId: reference.pluginId, occurrenceId: 'app-compose',
              title: 'Compose', scopes: ['agent'], surfaces: ['agent'], dangerLevel: 'safe', available: true,
              execution: { target: 'client', client: { artifactId: 'app', exportName: 'activate' }, platforms: ['web'] },
            },
          } } : {}) },
        });
        describeOwnMachine = async method => {
          expect(method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
          return machineRoster;
        };
      }
      const diagnostics = vi.spyOn(logger, 'debug');
      const controller = new AbortController();
      const coordinate = (signal: AbortSignal) => createProductionDaemonWorkflowRuntime({ credentials, accountId, serverId })
        .createCoordinatorForMachine({ machineId, serverIdentityId: serverId, savedSecretOperationContext,
        machineAdmissionTransport: unavailable, machineActionDirectTargetTransport: { machineId, invoke: describeOwnMachine },
      })({ runId, attempt: 0, expectedRevision: storage.run().revision,
        ...(origin.kind === 'automation' ? { automationId: origin.automationId, automationCause: origin.cause,
          causeWorkDepth: 0, definitionEnvelope: JSON.stringify({ t: 'plain', v: {
            workspace: { directory: tmpdir() }, executionTarget: { kind: 'session' }, inlineDefinition: definition,
          } }),
        } : { acceptedEnvelope }),
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, signal });
      const running = coordinate(controller.signal);
      try {
        if (asks) {
          const artifactId = await Promise.race([approvalCreated.promise, running.then(result => {
            throw new Error(`Account Workflow Action settled before approval: ${JSON.stringify(result)}`);
          })]);
          expect(writes).toEqual([]);
          const artifact = authored.artifacts.read(artifactId);
          if (!artifact) throw new Error('Missing pending approval Artifact');
          expect(artifact).toMatchObject({ ownerAccountId: accountId, access: 'owner' });
          const value = decodePlainArtifactStoredContent(artifact.body);
          if (!value || typeof value !== 'object' || !('body' in value) || typeof value.body !== 'string') throw new Error('Missing approval body');
          expect(StoredTargetActionApprovalRequestV1Schema.parse(JSON.parse(value.body))).toMatchObject({
            status: 'open', qualifiedActionId: actionId,
            executionOriginV1: { accountId, caller: { kind: 'workflowRun', runId,
              authenticatedStarterV1: { requestRef: runId, requester: { serverId, accountId } } } },
          });
          const readLeaf = () => storage.rows().find(row => row.index.parentRecordId !== null);
          await vi.waitFor(() => {
            expect(readLeaf()?.index.lifecycle).toBe('waiting_for_approval');
          });
          const held = readLeaf()!;
          expect(openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: held.index.id,
              sequence: held.index.sequence, parentRecordId: held.index.parentRecordId,
              memberOrdinal: held.index.memberOrdinal, attempt: held.index.attempt },
            envelope: parseWorkflowStoredContentEnvelopeV1(held.contentEnvelope),
          })).toMatchObject({ kind: 'available', content: {
            execution: { output: { kind: 'approval_request_created', actionId: 'action.invoke', artifactId } },
          } });
          expect(writes).toEqual([]);
          // The receiving daemon gets the starter's Account from authenticated Home ingress.
          const deciding = createCliActionExecutorFromCredentials({
            credentials, readCredentials: async () => credentials, serverId, serverIdentityId: serverId, serverApiUrl: home,
            machineId, pluginActionExecutionOwner: 'current_process', admittedAccountEncryptionMode: 'plain',
            targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({ credentials }),
          });
          const decide = (decision: 'approve' | 'reject') => deciding.execute('approval.request.decide', { artifactId, decision }, {
            surface: 'rpc', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
            actionCaller: { kind: 'host' },
          });
          if (restarts) {
            // Shut down the live invocation and reconstruct over the same durable Run and Artifact.
            controller.abort();
            await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
            expect(readLeaf()?.index.lifecycle).toBe('waiting_for_approval');
            const restart = new AbortController();
            onTestFinished(() => restart.abort());
            const reclaimed = await coordinate(restart.signal);
            const store = createCliApprovalsArtifactStore({ credentials });
            const approval = await store.targetActionApprovalsGet({ artifactId });
            expect({ reclaimed, lifecycle: readLeaf()?.index.lifecycle, approval: approval?.status, writes }).toEqual({
              // The ended call closed its own question, so the reclaimed step reports that ending.
              reclaimed: { state: 'interrupted', reason: 'approval_canceled' },
              lifecycle: 'failed', approval: 'canceled', writes: [],
            });
            await expect(decide('approve')).resolves.toMatchObject({ ok: false, errorCode: 'approval_not_open' });
            expect(writes).toEqual([]);
            expect(foreignAccountReads).toEqual([]);
            return;
          }
          const decision = await decide(declines ? 'reject' : 'approve');
          expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
        }
      } catch (error) {
        controller.abort();
        await Promise.allSettled([running]);
        throw error;
      }
      const result = await running;
      const refusal = scenario === 'missing-app' ? 'plugin_action_client_target_unavailable'
        : scenario === 'policy-disabled' ? 'action_disabled' : null;
      const admission = diagnostics.mock.calls.find(([message]) => message.includes('Trigger admission refused'))?.[1];
      diagnostics.mockRestore();
      if (isClient) {
        expect(result, JSON.stringify({ result, admission })).toMatchObject({
          state: 'failed', reason: 'target_unavailable', admission: 'refused',
        });
        expect(storage.rows()).toEqual([]);
        expect(foreignAccountReads).toEqual([]);
        return;
      }
      if (asks) {
        expect(result).toMatchObject(declines
          ? { state: 'interrupted', reason: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE }
          : { state: 'succeeded' });
        expect(writes).toEqual(declines ? [] : [expect.objectContaining({ expectedRevision: 'absent',
          content: { t: 'plain', v: { v: 1, values: { 'from-the-starter': expect.objectContaining({ value: 'approved content' }) } } } })]);
        expect(foreignAccountReads).toEqual([]);
        return;
      }
      expect(result, JSON.stringify({ result, admission })).toMatchObject(refusal
        ? { state: scenario === 'missing-app' ? 'interrupted' : 'failed', reason: refusal } : { state: 'succeeded' });
      if (scenario === 'policy-disabled') {
        const direct = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl: home,
          savedSecretOperationContext, accountPluginActions: true });
        expect(await direct.execute('action.spec.get', { id: actionId }, { surface: 'agent' }))
          .toMatchObject({ ok: false, errorCode: refusal });
        expect(await direct.execute('action.invoke', { action: echoAction, input }, { surface: 'agent' }))
          .toMatchObject({ ok: false, errorCode: 'plugin_action_unavailable', effectAttempted: false });
      }
      if (isMachine) expect(accountSelectionReads, 'Home selection reads per Machine-placed plugin step').toBe(0);
      const leaf = storage.rows().find(row => row.index.parentRecordId !== null);
      if (!leaf) throw new Error('Missing durable plugin step invocation');
      expect(openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: leaf.index.id,
          sequence: leaf.index.sequence, parentRecordId: leaf.index.parentRecordId, memberOrdinal: leaf.index.memberOrdinal, attempt: leaf.index.attempt },
        envelope: parseWorkflowStoredContentEnvelopeV1(leaf.contentEnvelope),
      })).toMatchObject({ kind: 'available', content: refusal ? { reason: { code: refusal } }
        : { result: isGuest ? { kind: 'unavailable' } : { key: 'from-the-starter', surface: 'agent' } } });
      if (isGuest) {
        expect(sourceReads).toContain('guest:source-instances');
        expect(sourceReads).not.toContain('owner:source-instances');
      }
      expect(foreignAccountReads).toEqual([]);
    });
  } finally {
    fetch.mockRestore();
    mocks.answerCurrentness.mockReset();
    restore();
    await app.close();
    resetInMemoryAccountSettingsContextForTests();
    resetActiveAccountSettingsSnapshotForTests();
  }
}, 60_000);

it.each(['allowed', 'profile-disabled', 'grant-denied'] as const)
('skips action.spec.get on Machine-placed contributed Action step when local catalog and grant are %s', async mode => {
  const accountId = 'account-w403-spec';
  const machineId = 'machine-w403-spec';
  const serverId = 'srv_w403_spec';
  const runId = 'aa043ea1-8cbb-43bc-803d-462cefacb60b';
  const credentialId = '8f250f0e-4f31-4f7d-8f68-61638b73b526';
  const pluginId = 'acme.workflow-w403-spec';
  const localId = 'echo';
  const actionId = `${pluginId}/actions/${localId}`;
  const profileId = 'profile-w403';
  const home = 'http://workflow-w403-spec.test';
  const credentials = {
    token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    encryption: null,
    credentialProvenance: 'stored_session' as const,
  };
  const workspaceRuntime = await pluginReloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
  });
  await workspaceRuntime.release();

  const machinePlugin = await createAuthoredAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: {
      resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
        serverUrl: home,
        resolveCurrentMachineId: () => machineId,
      }),
    },
    plugins: [{
      manifest: createPluginManifestV2Fixture({
        id: pluginId,
        contributes: {
          actions: [{
            id: localId,
            title: 'Echo',
            dangerLevel: 'safe',
            scopes: ['global'],
            surfaces: ['agent', 'cli'],
            execution: { target: 'daemon' },
            inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
            resultSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
          }],
        },
      }),
      files: {
        'daemon.mjs': 'export function activate(api) { api.actions.register("echo", async input => ({ key: input.key })); }',
      },
    }],
  });
  onTestFinished(() => machinePlugin.dispose());

  const app = fastify();
  const features = registerAccountHomeHttp(app, { accountId, serverId });
  await registerAuthoredAccountActionRelease(app, accountId, {});
  app.get(PROMPT_LIBRARY_ROWS_ROUTE_V1, async () => ({
    status: 'listed',
    rows: [{
      key: 'role-overrides',
      revision: 1,
      content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } },
    }],
  }));
  const starter = { requestRef: 'starter-w403', requester: { serverId, accountId } };
  const grant = mode === 'grant-denied'
    ? { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['machines.list', 'workflow.run.start'] } }
    : API_TOKEN_FULL_GRANT_V1;
  const externalAuth = ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1,
    token: 'accepted-workflow-root',
    binding: {
      serverIdentityId: serverId,
      accountId,
      principalId: accountId,
      credentialId,
      grant,
      custodianAccountId: accountId,
      machineId,
      installationId: 'workflow-installation',
      actionId: 'workflow.run.start',
      requestId: starter.requestRef,
      requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId },
      admittedMachineRole: 'manage',
    },
  });
  const definition: WorkflowDefinitionV1 = {
    version: 1,
    inputs: [],
    defaults: {},
    blocks: [{
      kind: 'action',
      id: 'lookup',
      actionId,
      input: { key: { kind: 'literal', value: 'hello' } },
    }],
  };
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    acceptedSnapshot: WorkflowAcceptedSnapshotV1Schema.parse({
      startedBy: 'user',
      definition,
      authoredDefinition: definition,
      workDepth: 0,
      metadata: null,
      frozenChildren: {},
      inputs: {},
      machineId,
      materializedLeaves: [{
        sourceKey: '$root',
        blockId: 'lookup',
        kind: 'action',
        actionId,
        selection: {},
        executionTarget: { kind: 'session' },
        authoredWorkspace: { kind: 'inherit' },
        actionInput: {},
        actionContract: {
          inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
          outputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
        },
      }],
      source: { kind: 'inline' },
      executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: tmpdir(), checkoutRootPath: tmpdir() } },
      origin: { kind: 'direct', actionPolicy: { authority: 'account_automation', approvalProfileId: profileId }, authenticatedStarterV1: starter },
      authorization: {
        principal: { kind: 'api', accountId, principalId: accountId, credentialId },
        admittedPermissionCeiling: 'default',
        externalActionExecutionAuthorization: externalAuth,
      },
    }),
  }));
  const storage = createWorkflowRunStorageTestkit({
    accountId,
    machineId,
    runId,
    origin: { kind: 'direct' },
    acceptedEnvelope,
  });
  app.post('/v3/automations/runs/workflow-storage', async (request) => (
    await storage.execute(request.body as WorkflowRunStorageTestkitOperation)
  ));
  app.post(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, async () => ({
    tokens: [{
      tokenId: credentialId,
      label: PrivateLabelReadV1Schema.parse({ content: { t: 'plain', v: 'w403' }, recipientEnvelope: null }),
      displayPrefix: 'hap_v1_8f250f0e',
      createdAt: new Date(1).toISOString(),
      lastUsedAt: null,
      expiresAt: null,
      hasEncryptionAccess: false,
      hasUnattendedTeamAccess: false,
      grant,
      parentTokenId: null,
      activeChildCount: 0,
      embedConfig: null,
    }],
  }));
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: home });
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
  mocks.answerCurrentness.mockResolvedValue({
    mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
  });

  const origCreateExecutor = cliActionExecutorFromCredentialsModule.createCliActionExecutorFromCredentials;
  let specGetCalls = 0;
  const executorSpy = vi.spyOn(cliActionExecutorFromCredentialsModule, 'createCliActionExecutorFromCredentials')
    .mockImplementation((...args) => {
      const executor = origCreateExecutor(...args);
      const origPrepare = executor.prepare.bind(executor);
      return {
        ...executor,
        prepare: ((actionIdArg: string, ...rest: unknown[]) => {
          if (actionIdArg === 'action.spec.get') specGetCalls++;
          return (origPrepare as (...a: unknown[]) => unknown)(actionIdArg, ...rest);
        }) as typeof executor.prepare,
      };
    });

  try {
    await runWithServerHttpBaseUrl(home, async () => {
      const baseSnapshot = await bootstrapAccountSettingsContext({
        credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false,
      });
      if (!baseSnapshot.scopeKey) throw new Error('Missing scopeKey');
      const catalog = await loadPromptLibraryCatalogV1({
        mode: 'plain',
        material: null,
        readRows: async () => PromptLibraryRowsListResponseV1Schema.parse(
          (await axios.get(`${home}${PROMPT_LIBRARY_ROWS_ROUTE_V1}`)).data,
        ),
      });
      expect(commitActivePromptLibraryCatalog({
        scopeKey: baseSnapshot.scopeKey,
        lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
        catalog,
      })).toBe(true);
      const snapshot = {
        ...baseSnapshot,
        approvalProfileCatalog: [{
          id: profileId,
          profile: {
            id: profileId,
            name: 'W403 profile',
            actions: {
              [actionId]: { enabled: mode !== 'profile-disabled' },
            },
          },
          access: 'owner' as const,
          revision: { headerVersion: 1, bodyVersion: 1 },
        }],
      };
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
        credentials,
        snapshot,
        serverHttpBaseUrl: home,
        isCurrent: async () => true,
      });
      const unavailable = async (): Promise<never> => { throw new Error('Unexpected transport'); };
      const installationKeys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(23));
      const result = await createProductionDaemonWorkflowRuntime({ credentials, accountId, serverId })
        .createCoordinatorForMachine({
          machineId,
          serverIdentityId: serverId,
          installationIdentity: { installationId: 'workflow-installation', privateKey: installationKeys.secretKey },
          savedSecretOperationContext,
          machineAdmissionTransport: unavailable,
          machineActionDirectTargetTransport: { machineId, invoke: unavailable },
        })({
          runId,
          attempt: 0,
          expectedRevision: storage.run().revision,
          acceptedEnvelope,
          accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        });
      if (mode === 'allowed') {
        expect(result, JSON.stringify(result)).toMatchObject({ state: 'succeeded' });
        expect(specGetCalls).toBe(0);
      } else if (mode === 'profile-disabled') {
        expect(result).toMatchObject({ state: 'failed', reason: 'action_disabled' });
      } else {
        expect(result).toMatchObject({ state: 'failed', reason: 'credential_scope_denied' });
      }
    });
  } finally {
    executorSpy.mockRestore();
    fetchSpy.mockRestore();
    mocks.answerCurrentness.mockReset();
    restore();
    await app.close();
    resetInMemoryAccountSettingsContextForTests();
    resetActiveAccountSettingsSnapshotForTests();
  }
}, 60_000);

describe('production daemon retained operation target', () => {
  let releaseHome = () => {};
  afterEach(() => { releaseHome(); vi.restoreAllMocks(); vi.useRealTimers(); });

  it.each(['admitted', 'missing', 'foreign-account'] as const)(
    'recovers Review Stop with the admitted Session requester (%s)', async (stamp) => {
      const requesterAccountId = 'review-requester', installedAccountId = 'machine-custodian';
      const machineId = 'shared-review-worker', installationId = 'shared-review-installation';
      const serverId = 'review-profile', homeId = 'srv_review_requester', home = 'http://review-recovery.test';
      const runId = '9c776918-ca33-4f2e-8e88-190143a0af79';
      const rootRecordId = '31ee6ad2-b79d-445c-a0d8-c5a50cae48cc';
      const sessionId = 'c123456789012345678901234', reviewId = 'stopped-review';
      const requester = { serverId: homeId, accountId: requesterAccountId };
      const credentialsFor = (accountId: string) => ({
        token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
        encryption: null, credentialProvenance: 'stored_session' as const,
      });
      const credentials = credentialsFor(requesterAccountId);
      const requesterBearer = `Bearer ${credentials.token}`;
      const installedBearer = `Bearer ${credentialsFor(installedAccountId).token}`;
      const reviewRound = { reviewId, roundOrdinal: 1 };
      const definition: WorkflowDefinitionV1 = { version: 1, defaults: {},
        inputs: [{ name: 'reviewRound', valueType: 'json', required: true }],
        blocks: [{ kind: 'wait', id: 'human', document: { text: 'Continue', references: [], attachments: [] } }],
      };
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: requesterAccountId, runId },
        acceptedSnapshot: {
          startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {},
          source: { kind: 'inline' }, inputs: { reviewRound }, machineId, executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
          materializedLeaves: [{ sourceKey: '$root', blockId: 'human', kind: 'wait', selection: {},
            authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' } }],
          origin: { kind: 'direct', originSessionId: sessionId, actionPolicy: { surface: 'agent', authority: 'account_automation' },
            actionRequestAttributionV1: { requestRef: runId, requester, persona: { serverId: homeId, sessionId }, origin: null } },
          authorization: { principal: { kind: 'session', sessionId }, admittedPermissionCeiling: 'default' },
        },
      }));
      const storage = createWorkflowRunStorageTestkit({ accountId: requesterAccountId, runId, machineId,
        origin: { kind: 'direct' }, acceptedEnvelope });
      const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
      const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: requesterAccountId, runId },
        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: '1',
          frontier: { nextBlockOrdinal: 0, paused: false } },
      }));
      const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: requesterAccountId, runId,
          recordId: rootRecordId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
          attempt: '0', logicalInvocationRecordId: rootRecordId },
      }));
      await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, parentAttempt: 0,
        accountCurrentness: witness, checkpointEnvelope, rootInvocation: { id: rootRecordId, contentEnvelope: rootEnvelope } });

      const app = fastify({ rewriteUrl: request => {
        const account = request.headers.authorization === requesterBearer ? 'requester'
          : request.headers.authorization === installedBearer ? 'installed' : 'unauthenticated';
        return `/${account}${request.url}`;
      } });
      onTestFinished(() => app.close());
      const reviewWrites: string[] = [];
      for (const [prefix, accountId] of [['requester', requesterAccountId], ['installed', installedAccountId]] as const) {
        app.register(async scope => {
          registerAccountHomeHttp(scope, { accountId, serverId: homeId, actionHttpBodyAlreadyEnabled: true });
          const artifacts = registerPlainArtifactRoutes(scope, accountId);
          artifacts.seed(reviewId,
            encodePlainArtifactStoredContent({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: accountId }),
            encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [{
              ordinal: 1, state: 'running', startedAt: 1, finishedAt: null, reviewerIds: ['reviewer'], runs: [],
            }] }) }));
          scope.addHook('onResponse', async (request, reply) => {
            if (request.method === 'POST' && request.routeOptions.url?.endsWith('/v1/artifacts/:id')
              && reply.statusCode < 400) reviewWrites.push(accountId);
          });
          if (accountId === requesterAccountId) {
            scope.post(WORKFLOW_RUN_STORAGE_HTTP_PATH, async request => {
              const operation = request.body as WorkflowRunStorageTestkitOperation;
              return operation.operation === 'recovery.list'
                ? { candidates: [{ run: storage.run(), parentAttempt: 0 }] }
                : await storage.execute(operation);
            });
          }
        }, { prefix: `/${prefix}` });
      }
      await app.ready();
      const restore = installAxiosFastifyAdapter({ app, origin: home });
      onTestFinished(restore);
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } })));
      mocks.answerCurrentness.mockResolvedValue({ ...witness, signingKeyFingerprint: null, updatedAt: 1 });
      onTestFinished(() => { fetchSpy.mockRestore(); mocks.answerCurrentness.mockReset(); });
      const readRound = async (bearer: string) => {
        const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${reviewId}`, headers: { authorization: bearer } });
        expect(response.statusCode).toBe(200);
        const row = response.json<{ header: string; body: string }>();
        const header = ReviewArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(row.header));
        const { body } = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(row.body));
        return openReviewArtifactV1({ artifactId: reviewId, header, body }).rounds[0];
      };

      await runWithServerHttpBaseUrl(home, async () => {
        const stopped = await createWorkflowRunStorageClient({ token: credentials.token, machineId }).execute({
          operation: 'cancel', runId, expectedRevision: storage.run().revision,
        });
        expect(stopped).toMatchObject({ intent: 'cancel_requested' });
        const runtime = createProductionDaemonWorkflowRuntime({ credentials, accountId: requesterAccountId, serverId });
        const recover = async () => await runtime.createRecoveryForMachine({
          machineId, serverIdentityId: homeId,
          ...(stamp === 'missing' ? {} : { requesterWorkAttributionV1: {
            serverId: homeId, accountId: stamp === 'admitted' ? requesterAccountId : installedAccountId, machineId, installationId,
          } }),
          machineAdmissionTransport: async () => { throw new Error('Stop must not admit new work'); },
          machineActionDirectTargetTransport: { machineId, invoke: async () => { throw new Error('No native work to recover'); } },
        })('control', undefined, runId);
        if (stamp === 'admitted') {
          await recover();
          expect(await readRound(requesterBearer)).toMatchObject({ state: 'cancelled', runs: [{ kind: 'workflow', runId }] });
          expect(storage.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
          expect(reviewWrites).toEqual([requesterAccountId]);
        } else {
          await expect(recover()).rejects.toMatchObject({ code: 'project_requester_credentials_unavailable' });
          expect(await readRound(requesterBearer)).toMatchObject({ state: 'running', runs: [] });
          expect(storage.run()).toMatchObject({ state: 'running', workflowCustodyState: 'pending' });
          expect(reviewWrites).toEqual([]);
        }
        expect(await readRound(installedBearer)).toMatchObject({ state: 'running', runs: [] });
      });
    });

  it.each(['local', 'remote', 'foreign-home', 'foreign-account', 'foreign-machine', 'foreign-request', 'foreign-action', 'account-action', 'failed'] as const)
  ('recovers an exact Action after losing its pre-acceptance observer and retains custody until physical settlement (%s)', async match => {
    const accountId = 'account-1', machineId = 'original-worker';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const rootId = '2aaf1a39-4c48-4904-83a4-7eae318dfc2c', childId = '33333333-3333-4333-8333-333333333333';
    const actionId = match === 'account-action' ? 'machines.managed.cancel' : 'machines.setup.apply';
    const actionRequestId = `${runId}/${childId}/0`;
    const targetMachineId = match === 'remote' ? 'native-worker' : machineId;
    const targetHomeId = match === 'foreign-home' ? 'another-home' : 'home';
    const actionInput: import('@happier-dev/protocol').JsonValue = match === 'account-action'
      ? { homeId: 'home', managedId: 'managed-1' }
      : { homeId: targetHomeId, machineId: targetMachineId, targets: [{ homeId: targetHomeId, machineId: targetMachineId,
        desiredRevision: 0, sources: [{ kind: 'direct', setup: {} }], recipePlans: [] }] };
    const failureCause = { phase: 'machines.setup.apply', errorClass: 'Error', errorCode: 'EACCES', httpStatus: null } as const;
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'action', id: 'setup', actionId, input: {} }] };
    releaseHome = publishServerHttpRuntimeOrigin('http://127.0.0.1:43187', 'https');
    mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
        startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, materializedLeaves: [],
        source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' }, originalCommittedRevision: 'a'.repeat(40) },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      } }));
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 1, paused: false } } }));
    const seal = (root: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: root ? rootId : childId,
        sequence: root ? '0' : '1', parentRecordId: root ? null : rootId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : 'action',
        invocationPath: { blockId: root ? '$root' : 'setup', scope: [] }, attempt: '0', logicalInvocationRecordId: root ? rootId : childId,
        ...(!root ? { execution: { kind: 'action' as const, actionId, actionRequestId, localInputId: 'setup-input', input: actionInput } } : {}) },
    }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
      rootInvocation: { id: rootId, contentEnvelope: seal(true) } });
    await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: storage.run().revision, checkpointEnvelope,
      invocations: [{ id: childId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', lifecycle: 'admitting', contentEnvelope: seal(false) }] });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      if (!String(url).endsWith('/v3/automations/runs/workflow-storage') || !body || typeof body !== 'object' || !('operation' in body))
        throw new Error('Unexpected Home write');
      return { status: 200, data: body.operation === 'recovery.list'
        ? { candidates: [{ run: storage.run(), parentAttempt: 0 }] } : await storage.execute(body as WorkflowRunStorageTestkitOperation) };
    });
    const operations = createHostActionOperationRuntime({ machineId: match === 'foreign-machine' ? 'another-worker' : targetMachineId,
      resolveAccountId: async () => match === 'foreign-account' ? 'another-account' : accountId,
      generateOperationId: () => 'native-setup' });
    const observer = new AbortController(), recovery = new AbortController();
    let opened!: () => void, finish!: () => void;
    const nativeOpened = new Promise<void>(resolve => { opened = resolve; });
    const physicalSettlement = new Promise<void>(resolve => { finish = resolve; });
    let nativeSignal: AbortSignal | undefined;
    // The native command boundary remains live after its original network
    // observer disappears. Abort requests stop; only command settlement ends custody.
    const caller = match === 'account-action' ? Promise.resolve() : operations.observeExecution({ actionId: match === 'foreign-action' ? 'machines.reboot' : actionId,
      actionRequestId: match === 'foreign-request' ? 'another-request' : actionRequestId, input: actionInput, rpcContext: { signal: observer.signal },
      execute: async context => { nativeSignal = context.signal; opened(); await physicalSettlement;
        return match === 'failed' ? { ok: false, errorCode: 'native_effect_failed', error: 'native_effect_failed', failureCause }
          : { ok: false, errorCode: 'cancelled', error: 'cancelled' }; } });
    void caller.catch(() => undefined);
    if (match !== 'account-action') await nativeOpened;
    observer.abort(new Error('lost observer'));
    // The RPC response is no longer observed; native ownership remains live.
    if (match !== 'account-action') expect(nativeSignal?.aborted).toBe(false);
    const methods: string[] = [];
    const invoke = async (method: string, request: unknown) => {
      methods.push(method);
      if (method === 'actionOperation.list.v2') return operations.handlers.listV2(request);
      if (method === 'actionOperation.get.v2') return operations.handlers.getV2(request);
      if (method === 'actionOperation.cancel.v1') return operations.handlers.cancel(request);
      throw new Error(`Unexpected native operation RPC: ${method}`);
    };
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
      expect(request.machineId).toBe(targetMachineId);
      return await invoke(request.method, request.request);
    });
    const runtime = createProductionDaemonWorkflowRuntime({ credentials: { token: 'token', encryption: null }, accountId, serverId: 'home' });
    const recover = runtime.createRecoveryForMachine({ machineId,
      machineAdmissionTransport: async () => { throw new Error('No new native work'); },
      machineActionDirectTargetTransport: { machineId, invoke } });
    try {
      await recover('startup', recovery.signal);
      if (match === 'account-action') {
        expect(storage.rowById(childId)?.index.lifecycle).toBe('outcome_uncertain');
        storage.requestControl('cancel_requested');
        await recover('control', recovery.signal);
        expect(storage.run().workflowCustodyState).toBe('settled');
        expect(methods).toEqual([]);
        return;
      }
      expect(nativeSignal?.aborted).toBe(false);
      expect(storage.run().workflowCustodyState).toBe('pending');
      if (match === 'failed') {
        finish();
        await operations.handlers.getV2({ operationId: 'native-setup', waitForTerminal: true });
        await expect.poll(() => storage.rowById(childId)?.index.lifecycle).toBe('failed');
        const envelope = parseWorkflowStoredContentEnvelopeV1(storage.rowById(childId)!.contentEnvelope);
        if (!envelope) throw new Error('Missing recovered progress envelope');
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', envelope,
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: childId,
            sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0' } });
        expect(opened).toMatchObject({ kind: 'available', content: { reason: { code: 'native_effect_failed', failureCause } } });
        return;
      }
      storage.requestControl('cancel_requested');
      await recover('control', recovery.signal);
      if (match !== 'local' && match !== 'remote') {
        expect(nativeSignal?.aborted).toBe(false);
        // An exact request inventory can prove our Action absent while unrelated
        // native work remains live. Foreign authority is not such evidence.
        expect(storage.run().workflowCustodyState).toBe(
          match === 'foreign-request' || match === 'foreign-action' ? 'settled' : 'pending');
        expect(methods).not.toContain('actionOperation.cancel.v1');
        return;
      }
      expect(nativeSignal?.aborted).toBe(true);
      expect(storage.rowById(childId)?.index.lifecycle).toBe('cancel_requested');
      expect(storage.run().workflowCustodyState).toBe('pending');
      expect(storage.run().state).toBe('running');
      expect(await operations.handlers.getV2({ operationId: 'native-setup' })).toMatchObject({ kind: 'found', operation: { state: 'running' } });
      finish();
      await operations.handlers.getV2({ operationId: 'native-setup', waitForTerminal: true });
      await expect.poll(() => storage.run().workflowCustodyState).toBe('settled');
      expect(storage.run().state).toBe('cancelled');
      expect(storage.rowById(childId)?.index.lifecycle).toBe('cancelled');
      expect(methods).toContain('actionOperation.cancel.v1');
    } finally { finish(); recovery.abort(); await caller.catch(() => undefined); }
  });

  it.each([
    { observation: 'cancelled', recoveringMachineId: 'original-worker', lifecycle: 'cancelled' },
    { observation: 'failed', recoveringMachineId: 'original-worker', lifecycle: 'failed' },
    { observation: 'absent', recoveringMachineId: 'replacement-worker', lifecycle: 'outcome_uncertain' },
    { observation: 'unreachable', recoveringMachineId: 'replacement-worker', lifecycle: 'cancel_requested' },
    { observation: 'not-recorded', recoveringMachineId: 'replacement-worker', lifecycle: 'cancel_requested' },
  ] as const)('recovers a stopped Browser open from its admitted machine ($observation)', async ({ observation, recoveringMachineId, lifecycle }) => {
    const accountId = 'account-1', admittedMachineId = 'original-worker';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const rootId = '2aaf1a39-4c48-4904-83a4-7eae318dfc2c', childId = '33333333-3333-4333-8333-333333333333';
    const actionId = BROWSER_VIEW_OPEN_ACTION_ID_V1;
    const actionRequestId = `${runId}/${childId}/0`;
    const input = { kind: 'openView', platform: 'web', engineOverride: 'managed', commandId: 'open-command',
      browserSessionId: 'browser-session', viewId: 'browser-view',
      target: { kind: 'externalUrl', targetId: 'page', url: 'https://example.test/' } };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'action', id: 'open', actionId, input: {} }] };
    const acceptedEnvelope = observation === 'not-recorded' ? '{}'
      : serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
          startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, materializedLeaves: [],
          source: { kind: 'inline' }, inputs: {}, machineId: admittedMachineId, executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId: admittedMachineId, directory: '/repo', checkoutRootPath: '/repo' } },
          origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        } }));
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 1, paused: false } } }));
    const seal = (root: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: root ? rootId : childId,
        sequence: root ? '0' : '1', parentRecordId: root ? null : rootId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : 'action',
        invocationPath: { blockId: root ? '$root' : 'open', scope: [] }, attempt: '0', logicalInvocationRecordId: root ? rootId : childId,
        ...(!root ? { execution: { kind: 'action' as const, actionId, actionRequestId, localInputId: 'open-input', input } } : {}) },
    }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId: recoveringMachineId,
      origin: { kind: 'direct' }, ...(acceptedEnvelope ? { acceptedEnvelope } : {}) });
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
      rootInvocation: { id: rootId, contentEnvelope: seal(true) } });
    await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: storage.run().revision, checkpointEnvelope,
      invocations: [{ id: childId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', lifecycle: 'admitting', contentEnvelope: seal(false) }] });
    storage.requestControl('cancelled');
    expect(storage.rowById(childId)?.index.lifecycle).toBe('cancel_requested');
    releaseHome = publishServerHttpRuntimeOrigin('http://127.0.0.1:43187', 'https');
    mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      if (String(url).endsWith(managedMachineActionEndpointPathV1('machines.managed.list'))) {
        expect(ManagedListInputV1Schema.parse(body)).toEqual({ homeId: 'home', enrolledMachineId: admittedMachineId });
        return { status: 200, data: ManagedListOutputV1Schema.parse({ machines: [] }) };
      }
      if (!String(url).endsWith('/v3/automations/runs/workflow-storage') || !body || typeof body !== 'object' || !('operation' in body))
        throw new Error('Unexpected Home write');
      return { status: 200, data: body.operation === 'recovery.list'
        ? { candidates: storage.run().workflowCustodyState === 'pending' ? [{ run: storage.run(), parentAttempt: 0 }] : [] }
        : await storage.execute(body as WorkflowRunStorageTestkitOperation) };
    });
    const operations = createHostActionOperationRuntime({ machineId: admittedMachineId, resolveAccountId: async () => accountId,
      generateOperationId: () => 'native-open' });
    if (observation === 'cancelled' || observation === 'failed') {
      const failureCode = observation === 'cancelled' ? 'cancelled' : 'browser_open_failed';
      await operations.observeExecution({ actionId, actionRequestId, input, rpcContext: {},
        execute: async () => ({ ok: false, errorCode: failureCode, error: failureCode }) });
      expect(await operations.handlers.getV2({ operationId: 'native-open', waitForTerminal: true }))
        .toMatchObject({ kind: 'found', operation: { state: observation } });
    }
    const lookups: { machineId: string; request: unknown }[] = [];
    const invoke = async (machineId: string, method: string, request: unknown) => {
      if (method === 'actionOperation.list.v2') {
        lookups.push({ machineId, request });
        if (observation === 'unreachable') throw new Error('Original daemon offline');
        return await operations.handlers.listV2(request);
      }
      if (method === 'actionOperation.get.v2') return await operations.handlers.getV2(request);
      throw new Error(`Unexpected native operation RPC: ${method}`);
    };
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(request => invoke(request.machineId, request.method, request.request));
    const runtime = createProductionDaemonWorkflowRuntime({ credentials: { token: 'token', encryption: null }, accountId, serverId: 'home' });
    const recover = runtime.createRecoveryForMachine({ machineId: recoveringMachineId,
      machineAdmissionTransport: async () => { throw new Error('Recovery must not admit new work'); },
      machineActionDirectTargetTransport: { machineId: recoveringMachineId,
        invoke: (method, request) => invoke(recoveringMachineId, method, request) } });
    await recover('startup');
    expect(lookups).toEqual(observation === 'not-recorded' ? [] : [{ machineId: admittedMachineId,
      request: { requestIdentity: { actionId, requestId: actionRequestId } } }]);
    expect(storage.rowById(childId)?.index.lifecycle).toBe(lifecycle);
    expect(storage.run()).toMatchObject({ state: 'cancelled',
      workflowCustodyState: lifecycle === 'cancel_requested' ? 'pending' : 'settled' });
  });

  it.each(['absent', 'unavailable', 'deleted-target', 'no-managed-row', 'home-forbidden',
    'wrong-managed-target', 'foreign-home', 'managed-unavailable'] as const)
  ('retires uncertain setup custody only with exact native absence or retained deletion authority (%s)', async observation => {
    const accountId = 'account-1', machineId = 'original-worker';
    const targetMachineId = observation === 'absent' || observation === 'unavailable' ? machineId : 'deleted-native-guest';
    const targetHomeId = observation === 'foreign-home' ? 'another-home' : 'home';
    const runId = '957e9e44-0508-51b7-b232-a1b0233e7f7a';
    const rootId = 'e0e41968-286d-4295-aedd-7adeddbd392a', childId = 'fbb604fc-2884-456b-8023-ec4d4cebd9f9';
    const actionId = 'machines.setup.apply';
    const input = { homeId: targetHomeId, machineId: targetMachineId, targets: [{ homeId: targetHomeId, machineId: targetMachineId,
      desiredRevision: 0, sources: [{ kind: 'direct', setup: {} }], recipePlans: [] }] };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'action', id: 'setup', actionId, input: {} }] };
    releaseHome = publishServerHttpRuntimeOrigin('http://127.0.0.1:43187', 'https');
    mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
        startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, materializedLeaves: [],
        source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' }, originalCommittedRevision: 'a'.repeat(40) },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      } }));
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } } }));
    // The retained #150 shape has a dispatch identity, but no acceptance output,
    // operation receipt or explicit proof that historical effects were absent.
    const seal = (root: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: root ? rootId : childId,
        sequence: root ? '0' : '1', parentRecordId: root ? null : rootId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : 'action',
        invocationPath: { blockId: root ? '$root' : 'setup', scope: [] }, attempt: '0', logicalInvocationRecordId: root ? rootId : childId,
        reason: { code: 'credential_scope_denied', failureCause: { phase: 'dispatch', errorClass: 'RpcError',
          errorCode: 'credential_scope_denied', httpStatus: null } },
        ...(!root ? { execution: { kind: 'action' as const, actionId, actionRequestId: `${runId}/${childId}/0`,
          localInputId: 'setup-input', input } } : {}) },
    }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
      rootInvocation: { id: rootId, contentEnvelope: seal(true) } });
    await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: storage.run().revision, checkpointEnvelope,
      invocations: [{ id: childId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0',
        lifecycle: 'outcome_uncertain', contentEnvelope: seal(false) }] });
    await storage.execute({ operation: 'transition', runId, expectedRevision: storage.run().revision, state: 'outcome_uncertain',
      checkpointEnvelope, invocationTransitions: [{ id: rootId, expectedLifecycle: 'pending',
        expectedContentRevision: storage.rowById(rootId)!.index.contentRevision, lifecycle: 'outcome_uncertain' }] });
    const childBytes = storage.rowById(childId)!.contentEnvelope;
    // The Home list projection owns allocation state. Desired Delete and an
    // unavailable guest alone do not establish that the original target is gone.
    const managedMachine = ManagedMachineV1Schema.parse({ id: 'retained-native', homeId: 'home',
      custodianAccountId: accountId, enrollmentAccountId: accountId,
      enrolledMachineId: observation === 'wrong-managed-target' ? 'another-native-guest' : targetMachineId,
      launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
      resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
      allocation: observation === 'managed-unavailable' ? 'bound' : 'confirmed-absent',
      creationState: 'active', desired: 'delete', desiredWhen: 'now', intentRevision: 2,
      observation: { observedAt: 1, availability: observation === 'managed-unavailable' ? 'unavailable' : 'absent' },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    const managedReads: unknown[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, config) => {
      if (String(url).endsWith(managedMachineActionEndpointPathV1('machines.managed.list'))) {
        const query = ManagedListInputV1Schema.parse(body);
        managedReads.push(query);
        expect(query).toEqual({ homeId: 'home', enrolledMachineId: targetMachineId });
        expect(config?.headers?.Authorization).toBe('Bearer token');
        // A foreign Account without read access receives a refusal, not a row.
        // Legitimate shared access is not refused merely because custody differs.
        if (observation === 'home-forbidden') throw Object.assign(new Error('Home read forbidden'),
          { response: { status: 403, data: { code: 'permission_denied' } } });
        return { status: 200, data: ManagedListOutputV1Schema.parse({ machines:
          observation === 'no-managed-row' || observation === 'unavailable' ? [] : [managedMachine] }) };
      }
      if (!String(url).endsWith('/v3/automations/runs/workflow-storage') || !body || typeof body !== 'object' || !('operation' in body))
        throw new Error('Unexpected Home write');
      return { status: 200, data: body.operation === 'recovery.list'
        ? { candidates: storage.run().workflowCustodyState === 'pending' ? [{ run: storage.run(), parentAttempt: 0 }] : [] }
        : await storage.execute(body as WorkflowRunStorageTestkitOperation) };
    });
    const operations = createHostActionOperationRuntime({ machineId: targetMachineId, resolveAccountId: async () => accountId });
    const methods: string[] = [];
    const invoke = async (method: string, request: unknown) => {
      methods.push(method);
      if (method !== 'actionOperation.list.v2') throw new Error('Recovery must not dispatch or cancel native work');
      // The real original operation owner is unreachable; Home remains a
      // separate authority, never an empty native-operation response.
      if (observation !== 'absent') throw new Error('Native owner transport unavailable');
      return await operations.handlers.listV2(request);
    };
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
      expect(request.machineId).toBe(targetMachineId);
      return await invoke(request.method, request.request);
    });
    const runtime = createProductionDaemonWorkflowRuntime({ credentials: { token: 'token', encryption: null }, accountId, serverId: 'home' });
    let admissions = 0;
    const recover = runtime.createRecoveryForMachine({ machineId,
      machineAdmissionTransport: async () => { admissions++; throw new Error('Recovery must not admit new native work'); },
      machineActionDirectTargetTransport: { machineId, invoke } });
    await recover('startup');
    if (observation === 'foreign-home') {
      expect(methods).toEqual([]);
      expect(managedReads).toEqual([]);
    } else expect(methods).toContain('actionOperation.list.v2');
    expect(methods.every(method => method === 'actionOperation.list.v2')).toBe(true);
    expect(admissions).toBe(0);
    expect(storage.run()).toMatchObject({ state: 'outcome_uncertain',
      workflowCustodyState: observation === 'absent' || observation === 'deleted-target' ? 'settled' : 'pending' });
    expect(storage.rowById(childId)).toMatchObject({ index: { lifecycle: 'outcome_uncertain' }, contentEnvelope: childBytes });
    expect(await storage.execute({ operation: 'get', runId })).toMatchObject({ checkpointEnvelope });
    const revision = storage.run().revision;
    await recover('reconnect');
    expect(storage.run().revision).toBe(revision);
    expect(storage.rowById(childId)!.contentEnvelope).toBe(childBytes);
    expect(admissions).toBe(0);
  });

  it.each([
    'absent',
    'deleted-environment',
    'profile-alias-with-server-identity',
    'deleted-controller',
    'live-operation',
    'environment-unavailable',
    'controller-unavailable',
    'foreign-home',
    'server-identity-foreign-home',
    'foreign-machine-operation',
  ] as const)
  ('retires uncertain deployment deploy custody only with exact controller absence or retained deletion authority (%s)', async observation => {
    const accountId = 'account-1', machineId = 'original-worker';
    const controllerMachineId = observation === 'absent' ? machineId : 'deploy-controller-1';
    const homeId = 'srv_deploy_home';
    const inputServerId = observation === 'foreign-home' || observation === 'server-identity-foreign-home' ? 'srv_another_home' : homeId;
    const runId = '289bb9f0-a117-48cb-a8d9-c07c67c6fffa';
    const rootId = 'e0e41968-286d-4295-aedd-7adeddbd392a', childId = '785a20f8-b1ae-4383-8786-f7d192cccc49';
    const environmentDetail = createDeploymentEnvironmentDetailV1();
    const environmentId = environmentDetail.environment.id;
    const actionId = 'deployments.deploy';
    const input = { serverId: inputServerId, environmentId, targetLinkId: 'target-link-1' };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'action', id: 'deploy', actionId, input: {} }] };
    const homeOrigin = 'http://127.0.0.1:43188';
    releaseHome = publishServerHttpRuntimeOrigin(homeOrigin, 'https');
    mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
        startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, materializedLeaves: [],
        source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' }, originalCommittedRevision: 'a'.repeat(40) },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      } }));
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } } }));
    const seal = (root: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: root ? rootId : childId,
        sequence: root ? '0' : '1', parentRecordId: root ? null : rootId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : 'action',
        invocationPath: { blockId: root ? '$root' : 'deploy', scope: [] }, attempt: '0', logicalInvocationRecordId: root ? rootId : childId,
        reason: { code: 'deployment_source_checkout_required', failureCause: { phase: 'deployment.source', errorClass: 'Error',
          errorCode: 'deployment_source_checkout_required', httpStatus: null } },
        ...(!root ? { execution: { kind: 'action' as const, actionId, actionRequestId: `${runId}/${childId}/0`,
          localInputId: 'deploy-input', input } } : {}) },
    }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
      rootInvocation: { id: rootId, contentEnvelope: seal(true) } });
    await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: storage.run().revision, checkpointEnvelope,
      invocations: [{ id: childId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0',
        lifecycle: 'outcome_uncertain', contentEnvelope: seal(false) }] });
    await storage.execute({ operation: 'transition', runId, expectedRevision: storage.run().revision, state: 'outcome_uncertain',
      checkpointEnvelope, invocationTransitions: [{ id: rootId, expectedLifecycle: 'pending',
        expectedContentRevision: storage.rowById(rootId)!.index.contentRevision, lifecycle: 'outcome_uncertain' }] });
    const childBytes = storage.rowById(childId)!.contentEnvelope;
    const managedMachine = ManagedMachineV1Schema.parse({ id: 'retained-controller', homeId,
      custodianAccountId: accountId, enrollmentAccountId: accountId, enrolledMachineId: controllerMachineId,
      launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Controller', choices: {} },
      resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
      allocation: 'confirmed-absent', creationState: 'active', desired: 'delete', desiredWhen: 'now', intentRevision: 2,
      observation: { observedAt: 1, availability: 'absent' }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    const app = fastify();
    let environmentReads = 0;
    const managedReads: unknown[] = [];
    app.get('/v1/deployments/environments/:environmentId', async (request, reply) => {
      environmentReads++;
      expect(request.headers.authorization).toBe('Bearer token');
      if (observation === 'environment-unavailable') {
        return reply.code(404).send({ ok: false, error: 'deployment_unavailable' });
      }
      return reply.code(200).send(DeploymentEnvironmentGetResultV1Schema.parse({
        ok: true,
        environment: {
          ...environmentDetail.environment,
          serverId: homeId,
          controllerMachineId,
          ...(observation === 'deleted-environment' ? { deletedAtMs: 1795732077105 } : {}),
        },
        targetLinks: [],
      }));
    });
    app.post(managedMachineActionEndpointPathV1('machines.managed.list'), async (request, reply) => {
      const query = ManagedListInputV1Schema.parse(request.body);
      managedReads.push(query);
      expect(query).toEqual({ homeId, enrolledMachineId: controllerMachineId });
      expect(request.headers.authorization).toBe('Bearer token');
      return reply.code(200).send(ManagedListOutputV1Schema.parse({
        machines: observation === 'deleted-controller' ? [managedMachine] : [],
      }));
    });
    app.post('/v3/automations/runs/workflow-storage', async (request, reply) => {
      const body = request.body as Record<string, unknown>;
      return reply.code(200).send(body.operation === 'recovery.list'
        ? { candidates: storage.run().workflowCustodyState === 'pending' ? [{ run: storage.run(), parentAttempt: 0 }] : [] }
        : await storage.execute(body as WorkflowRunStorageTestkitOperation));
    });
    await app.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: homeOrigin });
    const operations = createHostActionOperationRuntime({
      machineId: observation === 'foreign-machine-operation' ? 'foreign-controller' : controllerMachineId,
      resolveAccountId: async () => accountId,
      generateOperationId: () => 'native-deploy-op',
    });
    let releaseLive = () => {};
    let liveSignal: AbortSignal | undefined;
    let liveRunner: Promise<unknown> | undefined;
    if (observation === 'live-operation' || observation === 'foreign-machine-operation') {
      let opened!: () => void;
      const nativeOpened = new Promise<void>(resolve => { opened = resolve; });
      const started = new Promise<void>(resolve => { releaseLive = resolve; });
      const observer = new AbortController();
      liveRunner = operations.observeExecution({
        actionId, actionRequestId: `${runId}/${childId}/0`, input, rpcContext: { signal: observer.signal },
        execute: async context => {
          liveSignal = context.signal;
          opened();
          await started;
          return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        },
      });
      void liveRunner.catch(() => undefined);
      await nativeOpened;
      observer.abort(new Error('lost observer'));
      expect(liveSignal?.aborted).toBe(false);
    }
    const methods: string[] = [];
    const invoke = async (method: string, request: unknown) => {
      methods.push(method);
      if (observation === 'deleted-controller' || observation === 'controller-unavailable') {
        throw new Error('Controller transport unavailable');
      }
      if (method === 'actionOperation.list.v2') return await operations.handlers.listV2(request);
      if (method === 'actionOperation.get.v2') return await operations.handlers.getV2(request);
      if (method === 'actionOperation.cancel.v1') return await operations.handlers.cancel(request);
      throw new Error(`Unexpected native operation RPC: ${method}`);
    };
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
      expect(request.machineId).toBe(controllerMachineId);
      return await invoke(request.method, request.request);
    });
    const runtime = createProductionDaemonWorkflowRuntime({
      credentials: { token: 'token', encryption: null },
      accountId,
      serverId: observation === 'profile-alias-with-server-identity' || observation === 'server-identity-foreign-home' ? 'env_url_profile' : homeId,
    });
    let admissions = 0;
    const recoveryController = new AbortController();
    const recover = runtime.createRecoveryForMachine({
      machineId,
      ...(observation === 'profile-alias-with-server-identity' || observation === 'server-identity-foreign-home' ? { serverIdentityId: homeId } : {}),
      machineAdmissionTransport: async () => { admissions++; throw new Error('Recovery must not admit new native work'); },
      machineActionDirectTargetTransport: { machineId, invoke },
    });
    try {
      await recover('startup', recoveryController.signal);
      if (observation === 'foreign-home' || observation === 'server-identity-foreign-home') {
        expect(environmentReads).toBe(0);
        expect(methods).toEqual([]);
        expect(managedReads).toEqual([]);
      } else if (observation === 'environment-unavailable') {
        expect(environmentReads).toBe(1);
        expect(methods).toEqual([]);
        expect(managedReads).toEqual([]);
      } else {
        expect(environmentReads).toBe(1);
        expect(methods).toContain('actionOperation.list.v2');
      }
      expect(admissions).toBe(0);
      if (observation === 'live-operation') {
        expect(methods).toContain('actionOperation.cancel.v1');
        expect(liveSignal?.aborted).toBe(true);
        expect(storage.run()).toMatchObject({ state: 'outcome_uncertain', workflowCustodyState: 'pending' });
        releaseLive();
        await liveRunner;
        await expect.poll(() => storage.run().workflowCustodyState).toBe('settled');
        expect(storage.run().state).toBe('outcome_uncertain');
        return;
      }
      const shouldSettle = observation === 'absent' || observation === 'deleted-environment'
        || observation === 'profile-alias-with-server-identity' || observation === 'deleted-controller';
      expect(storage.run()).toMatchObject({ state: 'outcome_uncertain',
        workflowCustodyState: shouldSettle ? 'settled' : 'pending' });
      expect(storage.rowById(childId)).toMatchObject({ index: { lifecycle: 'outcome_uncertain' }, contentEnvelope: childBytes });
      expect(await storage.execute({ operation: 'get', runId })).toMatchObject({ checkpointEnvelope });
      const revision = storage.run().revision;
      await recover('reconnect', recoveryController.signal);
      expect(storage.run().revision).toBe(revision);
      expect(storage.rowById(childId)!.contentEnvelope).toBe(childBytes);
      expect(admissions).toBe(0);
    } finally {
      releaseLive();
      recoveryController.abort();
      await liveRunner?.catch(() => undefined);
      restoreHttp();
      await app.close();
    }
  });

  it.each(['exact', 'local-only', 'pending', 'foreign-account', 'foreign-machine', 'absent', 'stored-absent', 'already-uncertain', 'cancel-requested-parent', 'cancelled-root-parent',
    'session-discovered', 'stored-session', 'stored-inputless-session', 'session-mismatch', 'lookup-unavailable',
    'pending-success', 'stored-pending-success', 'already-stopped-success', 'pending-failure', 'miswired-success', 'foreign-session-success', 'stop-unconfirmed'] as const)
  ('recovers cancelled startup from its %s original owner through fresh production recovery wiring', async match => {
    const accountId = 'account-1';
    const machineId = 'original-worker';
    const late = ['pending-success', 'stored-pending-success', 'already-stopped-success', 'pending-failure', 'miswired-success', 'foreign-session-success', 'stop-unconfirmed'].includes(match);
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const rootId = '2aaf1a39-4c48-4904-83a4-7eae318dfc2c';
    const childId = '33333333-3333-4333-8333-333333333333';
    const home = 'http://127.0.0.1:43187';
    releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
    mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'step', id: 'launch', document: { text: 'launch', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
    ] };
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
        startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, materializedLeaves: [],
        source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' }, originalCommittedRevision: 'a'.repeat(40) },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      } }));
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } } }));
    const creationKey = `workflow:${runId}:${childId}`;
    const localId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: childId });
    const correspondence = buildSessionCreationCorrespondence({
      identity: { callerCreationNamespace: JSON.stringify(['workflow', 'home', runId]),
        creationKey: match === 'foreign-session-success' ? 'another-startup' : creationKey },
      recipe: { execution: { machineId, directory: { kind: 'path', path: '/repo' } },
        organization: { folderId: null, tagIds: [] }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
    });
    let session = createSessionRecordFixture({ id: 'c111111111111111111111111', encryptionMode: 'plain',
      active: late && match !== 'already-stopped-success',
      metadata: JSON.stringify({ machineId, path: '/repo', sessionCreationCorrespondenceV1: match === 'session-mismatch'
        ? { ...correspondence, sessionCreationTag: 'create:v1:' + 'x'.repeat(43) } : correspondence }) });
    // The canonical Stop owner now persists its existing explicit-stop intent
    // before physical termination. Only its HTTP persistence boundary is fake.
    vi.spyOn(axios, 'patch').mockImplementation(async (url, body: unknown) => {
      if (!String(url).endsWith(`/v2/sessions/${session.id}`) || !body || typeof body !== 'object'
        || !('metadata' in body) || !body.metadata || typeof body.metadata !== 'object'
        || !('ciphertext' in body.metadata) || typeof body.metadata.ciphertext !== 'string'
        || !('expectedVersion' in body.metadata) || body.metadata.expectedVersion !== session.metadataVersion) {
        throw new Error('Unexpected Session Stop metadata persistence');
      }
      session = { ...session, metadata: body.metadata.ciphertext, metadataVersion: session.metadataVersion + 1 };
      return { status: 200, data: { success: true, metadata: { version: session.metadataVersion } } };
    });
    mocks.lookupSessionsByTags.mockImplementation(async ({ tags }) => match === 'lookup-unavailable'
      ? { state: 'unavailable' } : { state: 'available', tags,
        sessions: match === 'session-discovered' || match === 'stored-session' || match === 'stored-inputless-session' || match === 'session-mismatch' ? [session] : [] });
    mocks.fetchSessionById.mockImplementation(async () => session);
    const stops: string[] = [];
    const discardedInputs: string[] = [];
    vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async ({ machineId: targetMachine, method, request }) => {
      if (targetMachine !== machineId || method !== RPC_METHODS.STOP_SESSION
        || !request || typeof request !== 'object' || !('sessionId' in request) || request.sessionId !== session.id) {
        throw new Error('Wrong startup Session Stop wiring');
      }
      expect(discardedInputs).toContain(localId);
      stops.push(session.id);
      if (match === 'stop-unconfirmed') return { status: 'requested' };
      if (match === 'already-stopped-success' || match === 'stored-inputless-session') return { status: 'not_found' };
      session = { ...session, active: false };
      return { status: 'stopped' };
    });
    const seal = (id: string, root: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id,
        sequence: root ? '0' : '1', parentRecordId: root ? null : rootId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : 'step',
        invocationPath: { blockId: root ? '$root' : 'launch', scope: [] }, attempt: '0', logicalInvocationRecordId: id,
        // Admission records the start before the Session launch can become observable.
        ...(root ? {} : { timing: { startedAt: new Date(1).toISOString() } }),
        ...(!root && (match === 'stored-absent' || match === 'stored-session' || match === 'stored-inputless-session' || match === 'stored-pending-success') ? { execution: { kind: 'action' as const, actionId: 'session.spawn_new',
          actionRequestId: creationKey, localInputId: creationKey, input: { creationKey }, output: {},
          awaitedOperations: [{ key: 'startup', serverId: 'home', machineId,
            operationId: match === 'stored-pending-success' ? 'original-startup' : 'lost-startup' }] } } : {}) },
    }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
      rootInvocation: { id: rootId, contentEnvelope: seal(rootId, true) } });
    await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: 1, checkpointEnvelope,
      invocations: [{ id: childId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0',
        lifecycle: match === 'already-uncertain' ? 'outcome_uncertain' : 'pending', contentEnvelope: seal(childId, false) }] });
    const operations = createHostActionOperationRuntime({ machineId: match === 'foreign-machine' ? 'foreign-worker' : machineId,
      resolveAccountId: async () => match === 'foreign-account' ? 'foreign-account' : accountId,
      generateOperationId: () => 'original-startup' });
    let finishStartup = () => {};
    let startup: ReturnType<typeof operations.observeExecution> | undefined;
    let acknowledgeStartup = () => {};
    const startupAccepted = new Promise<void>(resolve => { acknowledgeStartup = resolve; });
    if (late || ['exact', 'local-only', 'pending', 'foreign-account', 'foreign-machine'].includes(match)) {
      startup = operations.observeExecution({ actionId: 'session.spawn_new',
        input: { creationKey, directory: { kind: 'path', path: '/repo' }, executionTarget: { serverId: 'home', machineId },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
          observeSessionCommit: true }, execute: async context => {
          if (match === 'pending' || late) {
            context.operationAcceptance?.accept({});
            await new Promise<void>(resolve => { finishStartup = resolve; acknowledgeStartup(); });
          }
          return late && match !== 'pending-failure' ? { ok: true, result: { sessionId: session.id } }
            : { ok: false, errorCode: 'DAEMON_RPC_UNAVAILABLE', error: 'Requester Session custody unavailable' };
        } });
      // The keyed spawn caller waits for native startup's terminal result.
      // Recovery observes the admitted operation while that caller is pending.
      if (match === 'pending' || late) {
        await startupAccepted;
        expect(await operations.handlers.getV2({ operationId: 'original-startup' })).toMatchObject({
          kind: 'found', operation: { operationId: 'original-startup', state: 'running' },
        });
      } else await startup;
    }
    storage.requestControl('cancel_requested');
    if (match === 'cancelled-root-parent') {
      // Retained QA-FIN37: a cancelled root survived while the parent was reclaimed.
      const root = storage.rowById(rootId)!;
      await storage.execute({ operation: 'invocations.fact', runId, parentAttempt: 0,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        invocationId: rootId, invocationAttempt: '0', expectedLifecycle: 'cancel_requested',
        expectedContentRevision: root.index.contentRevision, lifecycle: 'cancelled', contentEnvelope: root.contentEnvelope });
    }
    if (match !== 'cancel-requested-parent' && !late) await storage.execute({ operation: 'transition', runId,
      expectedRevision: storage.run().revision, state: match === 'cancelled-root-parent' ? 'claimed' : 'cancelled', checkpointEnvelope });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      if (new URL(String(url)).pathname === `/v2/sessions/${session.id}/pending/${encodeURIComponent(localId)}/discard`) {
        expect(body).toEqual({ reason: 'session_input_cancelled' });
        discardedInputs.push(localId);
        return { status: 200, data: { ok: true } };
      }
      if (!String(url).endsWith('/v3/automations/runs/workflow-storage') || !body || typeof body !== 'object' || !('operation' in body)) throw new Error('Unexpected Home write');
      return { status: 200, data: body.operation === 'recovery.list'
        ? { candidates: [{ run: storage.run(), parentAttempt: 0 }] }
        : await storage.execute(body as WorkflowRunStorageTestkitOperation) };
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (new URL(url).pathname === `/v2/sessions/${session.id}`) {
        return { status: 200, data: { session } };
      }
      if (new URL(url).pathname === `/v2/sessions/${session.id}/messages/by-local-id/${encodeURIComponent(localId)}/reply`) {
        return { status: 200, data: SessionMessageReplyReadResultV1Schema.parse(match === 'stored-inputless-session'
          ? { v: 1, status: 'none' }
          : { v: 1, status: 'available', progress: { v: 1, mode: 'wait', disposition: 'observing',
            acceptedTurnId: 'original-turn', outcome: { kind: 'answer', result: { sessionId: session.id, messageId: 'reply' } } } }) };
      }
      if (url.includes('/messages/by-local-id/') && match === 'stored-inputless-session') return { status: 200, data: { message: null } };
      if (url.includes('/messages/by-local-id/')) return { status: 200, data: { message: {
        id: 'input', seq: 1, localId, createdAt: 1, updatedAt: 1,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'launch' } } },
      } } };
      if (url.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId: session.id, updatedAt: 3,
        turns: [{ turnId: 'original-turn', status: 'completed', startedAt: 1, updatedAt: 3,
          transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1,
            endSeqInclusive: 2, finalAssistantMessageSeq: 2 } }] } };
      if (url.includes('/messages?')) return { status: 200, data: { hasMore: false, messages: [{ id: 'reply', seq: 2,
        localId: null, createdAt: 2, updatedAt: 2, content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'original result' } } } }] } };
      if (url.endsWith('/pending')) return { status: 200, data: { pending: [], version: 0 } };
      return { status: 200, data: { machine: { id: machineId,
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } } };
    });
    const methods: string[] = [];
    const invoke = async (method: string, request: unknown) => {
      methods.push(method);
      if (method.endsWith('actionOperation.list.v2')) return await operations.handlers.listV2(request);
      if (method.endsWith('actionOperation.get.v2')) return match === 'miswired-success'
        ? { kind: 'found', operation: { ...operations.store.list({ accountId, machineId }).items[0], operationId: 'wrong-startup' } }
        : await operations.handlers.getV2(request);
      if (method.endsWith('actionOperation.cancel.v1')) return await operations.handlers.cancel(request);
      throw new Error(`Recovery must not launch or replay work: ${method}`);
    };
    bindApiSessionSocketMock(mocks.io, createApiSessionSocketStub({ async emitWithAck(event, payload) {
      // A same-daemon terminal operation remains observable through its
      // installed transport when the Home socket cannot deliver another RPC.
      if (match === 'local-only') throw Object.assign(new Error('Home RPC unavailable'), { code: 'ECONNABORTED' });
      if (event !== SOCKET_RPC_EVENTS.CALL || !payload || typeof payload !== 'object' || !('method' in payload)
        || typeof payload.method !== 'string' || !('params' in payload)) throw new Error('Unexpected RPC');
      return { ok: true, result: await invoke(payload.method, payload.params) };
    } }));
    const runtime = createProductionDaemonWorkflowRuntime({ credentials: { token: 'token', encryption: null }, accountId, serverId: 'home' });
    const controller = new AbortController();
    try {
      const recover = runtime.createRecoveryForMachine({ machineId, machineAdmissionTransport: async () => { throw new Error('No new input'); },
        machineActionDirectTargetTransport: { machineId, invoke } });
      await recover('startup', controller.signal);
      if (late) {
        expect(storage.rowById(childId)?.index.lifecycle).toBe('cancel_requested');
        expect(storage.run().workflowCustodyState).toBe('pending');
        expect(stops).toEqual([]);
        finishStartup();
        await operations.handlers.getV2({ operationId: 'original-startup', waitForTerminal: true });
        if (match === 'pending-success' || match === 'stored-pending-success' || match === 'already-stopped-success' || match === 'pending-failure') {
          // The production completion wait must wake recovery without another control/hint.
          await expect.poll(() => storage.run().workflowCustodyState).toBe('settled');
          expect(storage.run().state).toBe('cancelled');
          expect(storage.rowById(childId)?.index.lifecycle).toBe(match === 'pending-failure' ? 'failed' : 'cancelled');
          expect([...new Set(stops)]).toEqual(match === 'pending-failure' ? [] : [session.id]);
          if (match !== 'pending-failure') {
            expect(session.active).toBe(false);
            const row = storage.rowById(childId)!;
            const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: {
              v: 1, purpose: 'invocation_progress', accountId, runId, recordId: childId,
              sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0',
            }, envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope)! });
            expect(opened.kind === 'available' ? opened.content : null).toMatchObject({
              execution: { kind: 'session_ready', sessionId: session.id }, reason: { code: 'workflow_startup_session_stopped' } });
          }
        } else {
          if (match === 'stop-unconfirmed') await expect.poll(() => stops.length).toBeGreaterThan(0);
          else await recover('control', controller.signal);
          expect(storage.run().workflowCustodyState).toBe('pending');
          expect(storage.rowById(childId)?.index.lifecycle).toBe('cancel_requested');
          expect(session.active).toBe(true);
          expect([...new Set(stops)]).toEqual(match === 'stop-unconfirmed' ? [session.id] : []);
        }
        return;
      }
      const settled = ['exact', 'local-only', 'absent', 'stored-absent', 'already-uncertain', 'cancel-requested-parent', 'cancelled-root-parent', 'session-discovered', 'stored-session', 'stored-inputless-session'].includes(match);
      expect(storage.run().state).toBe('cancelled');
      expect(storage.run().workflowCustodyState).toBe(settled ? 'settled' : 'pending');
      expect(storage.rowById(childId)?.index.lifecycle).toBe(match === 'exact' || match === 'local-only' ? 'failed'
        : ['absent', 'stored-absent', 'already-uncertain', 'cancel-requested-parent', 'cancelled-root-parent'].includes(match) ? 'outcome_uncertain'
        : match === 'session-discovered' || match === 'stored-session' ? 'completed'
        : match === 'stored-inputless-session' ? 'cancelled' : 'cancel_requested');
      if (match !== 'stored-absent' && match !== 'stored-session' && match !== 'stored-inputless-session') expect(methods).toContain('actionOperation.list.v2');
      if (match === 'stored-inputless-session') {
        expect(stops).toEqual([session.id]);
        expect(session.active).toBe(false);
        const row = storage.rowById(childId)!;
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: {
          v: 1, purpose: 'invocation_progress', accountId, runId, recordId: childId,
          sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0',
        }, envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope)! });
        expect(opened.kind === 'available' ? opened.content : null).toMatchObject({
          execution: { kind: 'session_ready', sessionId: session.id }, reason: { code: 'workflow_startup_session_stopped' } });
      }
      if (match === 'session-discovered' || match === 'stored-session') {
        const row = storage.rowById(childId)!;
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: {
          v: 1, purpose: 'invocation_progress', accountId, runId, recordId: childId,
          sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0',
        }, envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope)! });
        expect(opened.kind === 'available' ? opened.content : null).toMatchObject({
          execution: { kind: 'session', sessionId: session.id, localInputId: localId }, result: 'original result' });
      }
    } finally { controller.abort(); finishStartup(); await startup; }
    if (match === 'exact' || match === 'local-only') {
      const row = storage.rowById(childId)!;
      const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: {
        v: 1, purpose: 'invocation_progress', accountId, runId, recordId: childId,
        sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0',
      }, envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope)! });
      expect(opened.kind === 'available' ? opened.content : null).toMatchObject({ execution: { kind: 'action',
        awaitedOperations: [{ operationId: 'original-startup', machineId }] }, reason: { code: 'DAEMON_RPC_UNAVAILABLE' } });
    }
  });

  it.each([
    'observation', 'Stop', 'native Stop',
    'same Home observation', 'foreign Home observation', 'same Home Stop', 'foreign Home Stop',
    'live serverIdentityId same Home observation', 'live serverIdentityId foreign Home observation', 'live serverIdentityId foreign Home Stop',
  ] as const)('keeps daemon retained %s on its original Machine after replacement', async phase => {
    const nativeStop = phase === 'native Stop';
    const stopping = phase.endsWith('Stop');
    const liveServerIdentity = phase.startsWith('live serverIdentityId ');
    const aliasedHome = liveServerIdentity || phase.startsWith('same Home') || phase.startsWith('foreign Home');
    const foreignHome = phase.includes('foreign Home');
    const operationHome = aliasedHome ? foreignHome ? 'srv_other_operation' : 'srv_daemon_operation' : 'home';
    // For live serverIdentityId foreign-Home cases, seed a stale profile pointing to
    // the foreign Home id to prove live serverIdentityId overrides settings.json.
    if (aliasedHome) {
      const savedHome = await seedTestServerProfile({ id: 'operation-profile',
        homeId: liveServerIdentity && foreignHome ? 'srv_other_operation' : 'srv_daemon_operation',
        serverUrl: 'http://127.0.0.1:43187' });
      onTestFinished(() => removeTestServerProfile(savedHome));
    }
    const actionId = nativeStop ? 'review.start' : 'projects.script.run';
    const accountId = 'account-1';
    const machineId = 'original-worker';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const rootId = '2aaf1a39-4c48-4904-83a4-7eae318dfc2c';
    const childId = '33333333-3333-4333-8333-333333333333';
    const home = 'http://127.0.0.1:43187';
    releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
    mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'script', actionId, input: {} },
    ] };
    const completion = freezeActionCompletionContractV1(getActionSpec(actionId).completion!);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
        startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {},
        materializedLeaves: [{ sourceKey: '$root', blockId: 'script', kind: 'action', actionId,
          selection: {}, executionTarget: { kind: 'session' }, authoredWorkspace: { kind: 'inherit' }, actionInput: {},
          actionContract: { inputSchema: {}, outputSchema: completion.terminalOutputSchema, completion } }],
        source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo', workspaceRefId: 'workspace' },
          originalCommittedRevision: 'a'.repeat(40) }, origin: { kind: 'direct', originSessionId: 'session-origin' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        resultDelivery: { kind: 'originating_session', originSessionId: 'session-origin' },
      } }));
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } } }));
    const operation = { version: 1, operationId: 'finite', revision: 1, actionId: 'projects.script.run', state: 'running',
      scope: { accountId, machineId }, title: 'Script', createdAt: 1, startedAt: 2, cancellation: 'supported',
      domainRef: { kind: 'projectCommand', purpose: 'script', serverId: operationHome, machineId,
        workspaceRefId: 'workspace', cwd: '/repo' } };
    const seal = (id: string, root: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id,
        sequence: root ? '0' : '1', parentRecordId: root ? null : rootId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : 'action',
        invocationPath: { blockId: root ? '$root' : 'script', scope: [] }, attempt: '0', logicalInvocationRecordId: id,
        ...(root ? {} : { execution: { kind: 'action' as const, actionId, actionRequestId: 'original',
          localInputId: 'original', input: {}, ...(nativeStop
            ? { output: { intent: 'review', sessionId: null, results: [{ key: 'codex', ok: true, result: { runId: 'native-run' } }] },
                awaitedRuns: [{ key: 'codex', runId: 'native-run' }] }
            : { output: { operation }, awaitedOperations: [{ key: 'command', serverId: operationHome,
                machineId, operationId: operation.operationId }] }) } }) },
    }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
      rootInvocation: { id: rootId, contentEnvelope: seal(rootId, true) } });
    await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: 1, checkpointEnvelope,
      invocations: [{ id: childId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0',
        lifecycle: stopping ? 'cancel_requested' : 'running', contentEnvelope: seal(childId, false) }] });
    await storage.execute({ operation: 'transition', runId, expectedRevision: 2, state: 'interrupted', checkpointEnvelope });
    // The server's opaque storage/HTTP and Socket.IO are the external boundaries.
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      if (!String(url).endsWith('/v3/automations/runs/workflow-storage')) throw new Error(`Unexpected Home write: ${url}`);
      if (!body || typeof body !== 'object' || !('operation' in body) || typeof body.operation !== 'string') throw new Error('Invalid storage request');
      // The real storage client produced this external HTTP body; the canonical server testkit checks its operation/CAS.
      return { status: 200, data: body.operation === 'recovery.list'
        ? { candidates: [{ run: storage.run(), parentAttempt: 0 }] }
        : await storage.execute(body as WorkflowRunStorageTestkitOperation) };
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const target = new URL(String(url));
      if (target.origin !== home) throw new Error('Configured workflow endpoint is unreachable');
      const pathname = target.pathname;
      const data = pathname === '/v1/machines' ? [{ id: machineId, replacedByMachineId: 'successor' }, { id: 'successor' }]
        : { machine: { id: decodeURIComponent(pathname.slice('/v1/machines/'.length)),
          storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } };
      return { status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() }, data };
    });
    const requests: string[] = [];
    const unavailable = { ok: false, error: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
    if (nativeStop) vi.useFakeTimers();
    const recoverySocket = createApiSessionSocketStub({ async emitWithAck(event, payload) {
      if (event !== SOCKET_RPC_EVENTS.CALL || !payload || typeof payload !== 'object' || !('method' in payload)
        || typeof payload.method !== 'string') throw new Error('Unexpected RPC boundary');
      requests.push(payload.method);
      if (nativeStop && payload.method === `${machineId}:execution.run.get`) return { ok: true, result: { run: {
        runId: 'native-run', callId: 'call', sidechainId: 'side', intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
      } } };
      if (nativeStop && payload.method === `${machineId}:execution.run.stop`) {
        await new Promise(resolve => setTimeout(resolve, 28_120));
        return { ok: true, result: { ok: true } };
      }
      if (stopping && payload.method === `${machineId}:actionOperation.get.v2`) return { ok: true, result: { kind: 'found', operation } };
      if (payload.method.startsWith(`${machineId}:`)) return unavailable;
      return { ok: true, result: payload.method.endsWith('cancel.v1') ? { kind: 'requested' } : { kind: 'not_found' } };
    } });
    bindApiSessionSocketMock(mocks.io, recoverySocket);
    const runtime = createProductionDaemonWorkflowRuntime({ credentials: { token: 'token', encryption: null }, accountId, serverId: aliasedHome ? 'operation-profile' : 'home' });
    const recover = runtime.createRecoveryForMachine({ machineId,
      ...(liveServerIdentity ? { serverIdentityId: 'srv_daemon_operation' } : {}),
      machineAdmissionTransport: async () => { throw new Error('Recovery must not enqueue new work'); },
      machineActionDirectTargetTransport: { machineId, invoke: async (method, request) => {
        const response: unknown = await recoverySocket.emitWithAck(SOCKET_RPC_EVENTS.CALL, { method: `${machineId}:${method}`, params: request });
        if (!response || typeof response !== 'object' || !('ok' in response) || response.ok !== true || !('result' in response)) {
          throw new Error('Machine operation unavailable');
        }
        return response.result;
      } },
    });
    if (nativeStop) {
      let settled = false;
      const pending = recover('startup').then(() => { settled = true; });
      // Recovery prepares its original Machine transport asynchronously. Start
      // measuring the retained Stop only after the boundary registered its timer.
      await vi.waitFor(() => expect(requests).toContain(`${machineId}:execution.run.stop`));
      try {
        await vi.advanceTimersByTimeAsync(20_000);
        expect(requests).toContain(`${machineId}:execution.run.stop`);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(8_120);
        await pending;
        expect(requests.filter(method => method.endsWith('execution.run.stop'))).toHaveLength(1);
      } finally {
        await vi.advanceTimersByTimeAsync(28_120);
        await pending;
      }
    } else {
      await recover('startup');
      expect(new Set(requests)).toEqual(new Set(foreignHome ? [] : stopping
        ? [`${machineId}:actionOperation.get.v2`, `${machineId}:actionOperation.cancel.v1`]
        : [`${machineId}:actionOperation.get.v2`]));
    }
    expect(storage.run().workflowCustodyState).toBe('pending');
    expect(storage.rowById(childId)?.index.lifecycle).toBe(stopping ? 'cancel_requested' : 'running');
  });
});

describe('production terminal Workflow recovery transport', () => {
  afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });
  it.each(['historical', 'stale_active', 'cancelled_last', 'pending', 'unconfirmed'] as const)('settles stopped historical detached custody through the installed Machine owner when remote raw RPC is unavailable (%s)', async scenario => {
    const accountId = 'account-1';
    const machineId = 'machine-1';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const rootId = '2aaf1a39-4c48-4904-83a4-7eae318dfc2c';
    const childId = '33333333-3333-4333-8333-333333333333';
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 1, paused: false } } }));
    const seal = (root: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: root ? rootId : childId,
        sequence: root ? '0' : '1', parentRecordId: root ? null : rootId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : 'step',
        invocationPath: { blockId: root ? '$root' : 'background', scope: [] }, attempt: '0', logicalInvocationRecordId: root ? rootId : childId,
        ...(root ? {} : { reason: { code: 'execution_run_input_not_observed' }, execution: { kind: 'detached_run' as const,
          runId: 'historical-native-run', localInputId: 'historical-input', runtimeSelection: {} } }) } }));
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'step', id: 'background', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
    ] };
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
        startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, materializedLeaves: [],
        source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'detached_run' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' }, originalCommittedRevision: 'a'.repeat(40) },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      } }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
      rootInvocation: { id: rootId, contentEnvelope: seal(true) } });
    await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: 1, checkpointEnvelope,
      invocations: [{ id: childId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0',
        lifecycle: scenario === 'cancelled_last' ? 'cancel_requested' : 'outcome_uncertain', contentEnvelope: seal(false) }] });
    storage.requestControl('cancelled');
    // Home HTTP/storage and the Machine process transport are the boundaries.
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      if (!String(url).endsWith('/v3/automations/runs/workflow-storage') || !body || typeof body !== 'object'
        || !('operation' in body)) throw new Error('Unexpected recovery effect');
      return { status: 200, data: body.operation === 'recovery.list' ? { candidates: [{ run: storage.run(), parentAttempt: 0 }] }
        : await storage.execute(body as WorkflowRunStorageTestkitOperation) };
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ version: 1, settingsVersion: 1 }) };
      }
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: {
        content: { t: 'plain', v: AccountSettingsSchema.parse({}) }, version: 1,
      } };
      if (path.startsWith('/v1/machines/')) return { status: 200, data: { machine: { id: machineId,
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } } };
      throw new Error(`Unexpected recovery HTTP read ${path}`);
    });
    await bootstrapAccountSettingsContext({ credentials: { token: 'token', encryption: null }, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false });
    let remoteReads = 0;
    let nativeReads = 0;
    let nativeStops = 0;
    bindApiSessionSocketMock(mocks.io, createApiSessionSocketStub({ async emitWithAck() {
      remoteReads++;
      return { ok: false, error: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
    } }));
    const runtime = createProductionDaemonWorkflowRuntime({ credentials: { token: 'token', encryption: null }, accountId });
    const recover = runtime.createRecoveryForMachine({ machineId,
      machineAdmissionTransport: async () => { throw new Error('Recovery must not admit work'); },
      machineActionDirectTargetTransport: { machineId, invoke: async (method, request) => {
        if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 2,
          results: { 'tool.executionRuns': { ok: true, data: { protocolVersion: 2, features: { detachedScope: true } } } } };
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP && request && typeof request === 'object'
          && 'runId' in request && request.runId === 'historical-native-run') {
          nativeStops++;
          return { ok: true };
        }
        if (method !== SESSION_RPC_METHODS.EXECUTION_RUN_GET || !request || typeof request !== 'object'
          || !('runId' in request) || request.runId !== 'historical-native-run') throw new Error('Unexpected native effect');
        nativeReads++;
        const terminal = scenario === 'historical' || scenario === 'stale_active' || scenario === 'cancelled_last' || scenario === 'pending' && nativeStops > 0;
        return { run: { runId: request.runId, callId: 'call', sidechainId: 'side', intent: 'agent',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default', retentionPolicy: 'resumable',
          runClass: 'long_lived', ioMode: 'request_response', status: terminal ? scenario === 'cancelled_last' ? 'cancelled' : 'failed' : 'running', startedAtMs: 1,
          ...(terminal ? { finishedAtMs: 2 } : {}),
          inputTurns: { occurrenceId: 'historical-occurrence', ...(scenario === 'stale_active' ? {
            current: { turnId: 'historical-turn', inputIds: ['historical-input'], state: 'active' },
          } : scenario === 'cancelled_last' ? {
            last: { turnId: 'historical-turn', inputIds: ['historical-input'], state: 'cancelled' },
          } : {}) } } };
      } },
    });
    await recover('startup');
    // Recovery consumes installed custody once, without reacquiring it through Home.
    expect(remoteReads).toBe(0);
    expect(nativeReads).toBe(scenario === 'historical' || scenario === 'stale_active' || scenario === 'cancelled_last' ? 1 : 2);
    expect(nativeStops).toBe(scenario === 'historical' || scenario === 'stale_active' || scenario === 'cancelled_last' ? 0 : 1);
    if (scenario === 'unconfirmed') {
      expect(storage.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'pending' });
      expect(storage.rowById(childId)?.index.lifecycle).not.toBe('cancelled');
      return;
    }
    expect(storage.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
    const row = storage.rowById(childId)!;
    expect(row.index.lifecycle).toBe('cancelled');
    const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'invocation_progress',
      accountId, runId, recordId: childId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0' },
      envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) });
    if (scenario !== 'cancelled_last') {
      expect(opened).toMatchObject({ kind: 'available', content: { uncertainPriorEffects: { activity: 'stopped' } } });
    }
    if (opened.kind === 'available') expect(opened.content.result).toBeUndefined();
  });
});

describe('production daemon detached Workflow admission', () => {
  let releaseHome = () => {};
  let releaseDetached = async () => {};
  afterEach(async () => {
    // Dispose IPC clients while their isolated Home and HTTP boundary remain
    // installed, never after restoring the surrounding process environment.
    try { await releaseDetached(); }
    finally { releaseDetached = async () => {}; }
  });

  it.each(['bound', 'misbound', 'missing-home', 'stopped-guest', 'preset-empty', 'preset-disabled', 'guest-session-preset',
    'carries admitted Bob Workflow custody through its real detached Action child Run into the sole inventory'] as const)(
    'completes Session then detached leaves through the admitted Run receiver (%s)', async binding => {
    // Registered before the installed fixture so its shutdown, bootstrap and
    // Home cleanup finish before these surrounding boundaries are restored.
    onTestFinished(() => {
      releaseHome(); releaseHome = () => {};
      mocks.answerCurrentness.mockReset();
      vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); reloadConfiguration(); resetInMemoryAccountSettingsContextForTests();
    });
    const bobWorkflow = binding === 'carries admitted Bob Workflow custody through its real detached Action child Run into the sole inventory';
    const accountId = bobWorkflow ? 'bob' : 'requester';
    const stoppedGuest = binding === 'stopped-guest';
    const presetCase = binding === 'preset-empty' || binding === 'preset-disabled';
    const guestPresetSession = binding === 'guest-session-preset';
    const ready = binding === 'bound' || presetCase || bobWorkflow;
    const overrides = binding === 'preset-disabled' || guestPresetSession ? { responseOptions: 'disabled' as const } : undefined;
    const workspaceWrites = binding === 'preset-disabled' || guestPresetSession ? 'deny' as const : undefined;
    const unset = { value: null, updatedAtMs: 1 };
    let preset = presetCase || guestPresetSession ? LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION,
      id: 'release-review', name: 'Release review', createdAt: 1, updatedAt: 1,
      ...(workspaceWrites ? { configuration: { model: unset, mode: unset, permissionIntent: unset, options: {}, workspaceWrites } } : {}),
      codingPromptBehaviorOverrides: overrides }) : null;
    const authoredPresetSelection = preset ? { profileId: preset.id,
      initialToolCalls: 'hidden' as const, permissionModeUpdatedAt: 123 } : {};
    let profileReads = 0;
    const custodianAccountId = bobWorkflow ? 'alice' : stoppedGuest || guestPresetSession ? 'other-machine-owner' : accountId;
    const machineRole = stoppedGuest ? 'use' : 'manage';
    const machineId = 'machine';
    const runId = bobWorkflow ? '7be4d65c-d3b7-4868-a416-b18d9ee29c1c' : 'detached-owner-run';
    const homeId = 'srv_detached_home';
    const home = 'https://session-home.test';
    const pluginId = 'acme.workflow-detached';
    const serverId = configuration.activeServerId;
    const accountCredentials = (sub: string) => ({
      token: `fixture.${Buffer.from(JSON.stringify({ sub, tokenEpoch: 0,
        session: 'detached-workflow', provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const,
    });
    const credentials = accountCredentials(accountId);
    const separateCustodian = bobWorkflow || guestPresetSession;
    const installedCredentials = separateCustodian ? accountCredentials(custodianAccountId) : credentials;
    const settings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1, actions: {},
      approvalWaivedSurfaces: { 'execution.run.start': ['rpc', 'agent'] } } });
    // Reuse installed Machine admission and Project/native launch ownership. The
    // Workflow transport below still supplies its account_automation principal.
    // Keep the helper's real loopback currentness socket beneath this file's RPC boundary mock.
    const nativeSocketClient = await vi.importActual<typeof import('socket.io-client')>('socket.io-client');
    mocks.io.mockImplementation(nativeSocketClient.io);
    const installed = await createInstalledProjectAgentLaunchFixture({ prepareProject: false, preserveLaunchEnvironment: true,
      serverId, homeServerIdentityId: homeId, accountActionCredentials: installedCredentials, accountSettings: settings,
      ...(separateCustodian ? { additionalAccountCredentials: [credentials, installedCredentials] } : {}),
      machineAccess: { custodianAccountId, role: machineRole },
      machineRpcMethods: [RPC_METHODS.CAPABILITIES_DESCRIBE],
      agentIsolationEnabled: false, agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) } });
    const directory = installed.f.directory;
    const installationIdentity = installed.f.installation;
    const receiver = installed.rpc;
    const readInstalledHome = vi.mocked(axios.get).getMockImplementation()!;
    const writeInstalledHome = vi.mocked(axios.post).getMockImplementation()!;
    const fetchInstalledHome = vi.mocked(globalThis.fetch).getMockImplementation()!;
    let admitted: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    let transport: ReturnType<typeof createWorkflowRunMachineTransport> | undefined;
    let controlServer: ReturnType<typeof createServer> | undefined;
    let finishNative: (() => void) | undefined;
    const observation = new AbortController();
    let coordination: Promise<unknown> | undefined;
    let workflowProducer: LiveWorkProducerV1 | undefined;
    const workflowOwners = createLiveWorkProducerGroup(() => workflowProducer ? [workflowProducer] : []);
    const inventory = createManagedActivityInventory({ producers: [createExecutionRunLiveWorkProducer(), workflowOwners] });
    releaseDetached = async () => {
      observation.abort();
      finishNative?.();
      await coordination?.catch(() => undefined);
      inventory.dispose();
      workflowOwners.dispose();
      const failures: unknown[] = [];
      const releaseOwned = async (release: () => Promise<unknown>) => {
        try { await release(); }
        catch (error) {
          failures.push(error);
          throw failures.length === 1 ? error
            : new AggregateError(failures, 'Detached Workflow fixture cleanup failed', { cause: failures[0] });
        }
      };
      try { await releaseOwned(async () => transport?.dispose()); }
      finally {
        try { await releaseOwned(() => installed.machine.shutdown()); }
        finally {
          try { await releaseOwned(async () => admitted?.dispose()); }
          finally {
            if (controlServer) await releaseOwned(() => new Promise<void>((resolve, reject) => {
              controlServer!.close(error => error ? reject(error) : resolve());
            }));
          }
        }
      }
    };
    releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
    const agentTarget = { kind: 'agent' as const, identity: { pluginId, localId: 'default' } };
    let nativeOpens = 0;
    let nativeReady!: () => void;
    const nativeOpened = new Promise<void>(resolve => { nativeReady = resolve; });
    const agentRuntime: AgentRuntime = { sessions: {
      open: createFixtureConversationOpener(async request => {
        if (workspaceWrites) expect(request.configuration?.workspaceWrites).toBe(workspaceWrites);
        nativeOpens++;
        let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
        return {
          async send(input) {
            const turnId = input.delivery.turnId;
            listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            listener?.({ kind: 'turn-start', turnId, startedBy: 'host' });
            finishNative = () => {
              finishNative = undefined;
              listener?.({ kind: 'message-delta', turnId, channel: 'assistant', text: 'complete' });
              listener?.({ kind: 'turn-complete', turnId });
            };
            nativeReady();
            return { status: 'admitted' };
          },
          async cancel(input) { return { status: 'requested', turnId: input.turnId }; },
          watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
          async dispose() {},
        };
      }),
    } };
    const plugin = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, agents: {
      default: { declaration: { title: 'Detached Workflow fixture', runtime: { kind: 'custom' }, primary: 'sessions',
        connectedAccounts: [{ purpose: 'subscription', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, credentialKinds: ['oauth'] }],
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true,
          workspaceWrites: 'deny', executionRunContext: { versions: [1] } } } },
        factory: async () => agentRuntime,
        sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } },
    } });
    admitted = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: directory,
      controller: pluginReloadController, plugins: [{ manifest: plugin.manifest, files: {
        'agent.mjs': 'let factory; export function configure(next) { factory = next; } export function createRuntime() { return factory(); }',
        'daemon.mjs': `import * as leaf from './agent.mjs';
          export function configure(callback) { leaf.configure(callback); return { activate }; }
          export function activate(api) { api.agents.register('default', leaf.createRuntime, {
            sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } }); }`,
      }, instantiateCommittedModule(module) {
        if (typeof module.configure !== 'function') throw new Error('Missing SDK fixture callback');
        const configured: unknown = module.configure(() => agentRuntime);
        if (!configured || typeof configured !== 'object' || !('activate' in configured) || typeof configured.activate !== 'function') {
          throw new Error('Missing SDK fixture activation');
        }
        return configured as import('@/plugins/runtime/types').PluginDaemonModuleNamespace;
      } }] });
    const poolRef = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'codex-pool' };
    const pool = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'group' as const, groupId: poolRef.groupId },
    } };
    const role = ResolvedRoleV1Schema.parse({ roleId: 'reviewer', name: 'Reviewer', instructions: [],
      engine: { agentTargetKey: 'happier.agent.claude/claude' }, runsAs: { kind: 'background_run', intent: 'review' },
      workspaceWrites: 'deny', secondOpinion: 'off', enabled: true });
    const sessionId = 'detached-sibling-session';
    let sessionLocalId = '';
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: !stoppedGuest,
      metadata: JSON.stringify({ machineId, path: directory, runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} },
        ...(stoppedGuest ? { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 1 } } : {}),
        sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
          identity: { callerCreationNamespace: 'detached-sibling', creationKey: sessionId },
          recipe: { execution: { machineId, directory: { kind: 'path', path: directory } },
            organization: { folderId: null, tagIds: [] }, agentTarget },
        }),
      }) });
    mocks.fetchSessionById.mockResolvedValue(session);
    const { callExactMachineRpc: nativeCallExactMachineRpc } = await vi.importActual<typeof machineRpc>('@/session/transport/rpc/machineRpc');
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
      if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION) return { type: 'success', sessionId };
      if (request.method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE) return { status: 'success', sessionId };
      if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return await nativeCallExactMachineRpc(request);
      throw new Error(`Unexpected sibling Session RPC: ${request.method}`);
    });
    const define = (profileId: string): WorkflowDefinitionV1 => ({ version: 1, inputs: [], defaults: {}, blocks: guestPresetSession ? [{
      kind: 'step', id: 'guest-session', document: { text: 'Session first', references: [], attachments: [] }, input: [],
      execution: { conversation: { kind: 'fresh' }, agentTarget, profileId, connectedServices: null }, result: { kind: 'text' },
    }] : bobWorkflow ? [{ kind: 'step', id: 'inspect', document: { text: 'Inspect.', references: [], attachments: [] },
      input: [], execution: { conversation: { kind: 'fresh' }, agentTarget, permissionMode: 'read-only', connectedServices: null },
      result: { kind: 'text' },
    }] : [
      ...(stoppedGuest ? [] : [{ kind: 'step' as const, id: 'session', document: { text: 'Session first', references: [], attachments: [] }, input: [],
        execution: { conversation: { kind: 'existing_session' as const, sessionId, machineId } }, result: { kind: 'text' as const } }]),
      { kind: 'step', id: 'review', document: { text: 'fixture', references: [], attachments: [] }, input: [],
        execution: { roleId: role.roleId, connectedServices: pool, ...authoredPresetSelection }, result: { kind: 'text' } },
    ] });
    // The run's connected-service materializer is reached over its ordinary
    // daemon HTTP boundary, independently of the real Action RPC receiver.
    // Another person's Run without a sign-in still asks for its own Agent home; a chosen sign-in brings one.
    const runBindings = bobWorkflow ? { v: 2 as const, bindingsByServiceId: {} } : pool;
    let materializations = 0;
    const fetchFixture: typeof fetchInstalledHome = async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/session-activity-changed') return Response.json(SessionActivityChangedResponseSchema.parse({ ok: true }));
      if (path === '/connected-service-run/materialize') {
        const request = ConnectedServiceRunMaterializeRequestSchema.parse(JSON.parse(String(options?.body)));
        expect(request).toMatchObject({ connectedServices: runBindings, cwd: directory });
        expect(request.requesterHome === true).toBe(bobWorkflow);
        materializations++;
        return Response.json(ConnectedServiceRunMaterializeSuccessResponseSchema.parse({ ok: true, result: {
          activationId: request.activationId, env: {}, connectedServicesBindings: runBindings,
          registration: { v: 1, activationId: request.activationId, runKey: request.runId, agentId: request.agentId,
            materializationKey: request.runId, connectedServicesBindings: runBindings, connectedServiceSelectionsEnv: {},
            sessionDirectory: directory, materializedRoot: null },
        } }));
      }
      if (path === '/connected-service-run/release' || path === '/connected-service-run/runtime-turn-completed') {
        ConnectedServiceRunReleaseRequestSchema.parse(JSON.parse(String(options?.body)));
        return Response.json(path.endsWith('/release') ? { ok: true, released: true } : { ok: true, accepted: true });
      }
      if (path === '/connected-service-run/generation-current') {
        expect(ConnectedServiceRunGenerationCurrentRequestSchema.parse(JSON.parse(String(options?.body))))
          .toMatchObject({ runnerPid: process.pid, registration: { connectedServicesBindings: runBindings } });
        return Response.json({ ok: true, current: true });
      }
      if (path === '/execution-run/admission') return Response.json({ admitted: true });
      if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(FeaturesResponseSchema.parse({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
      return await fetchInstalledHome(url, options);
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchFixture);
    // 928ad0bf41 pairs control HTTP with bundled Undici. Exercise that real
    // transport instead of assuming it uses the process-global fetch mock.
    controlServer = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const result = await fetchFixture(`http://127.0.0.1${request.url}`, { body: Buffer.concat(chunks).toString('utf8') });
      response.writeHead(result.status, { 'content-type': 'application/json' });
      response.end(await result.text());
    });
    await new Promise<void>(resolve => controlServer!.listen(0, '127.0.0.1', resolve));
    const address = controlServer.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture control HTTP address');
    writeDaemonState({ pid: process.pid, httpPort: address.port, startedAt: Date.now(),
      startedWithCliVersion: 'fixture', controlToken: 'detached-fixture-control' });
    vi.spyOn(axios, 'get').mockImplementation(async (url, requestOptions) => {
      const path = new URL(String(url)).pathname;
      if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
        expect(new URL(String(url)).origin).toBe(home);
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ version: 1, settingsVersion: 0, updatedAt: 1 }) };
      }
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
      if (path.endsWith('/messages/reply-capability')) return { status: 200,
        data: SessionMessageReplyCapabilityV1Schema.parse({ v: 1, protocolVersions: [1] }) };
      if (path.endsWith('/reply')) return { status: 200, data: SessionMessageReplyReadResultV1Schema.parse({ v: 1,
        status: 'available', progress: { v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: 'session-turn',
          outcome: { kind: 'answer', result: { sessionId, messageId: 'session-answer' } } } }) };
      if (path.includes('/messages/by-local-id/')) return { status: 200, data: { message: {
        id: 'session-question', seq: 1, localId: sessionLocalId, createdAt: 1, updatedAt: 1,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Session first' } } },
      } } };
      if (path.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 3,
        turns: [{ turnId: 'session-turn', status: 'completed', startedAt: 1, updatedAt: 3,
          transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1,
            endSeqInclusive: 2, finalAssistantMessageSeq: 2 } }] } };
      if (path.endsWith('/messages')) return { status: 200, data: { hasMore: false, messages: [{ id: 'session-answer', seq: 2,
        localId: null, createdAt: 2, updatedAt: 2,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Session complete' } } } }] } };
      if (path.endsWith('/pending')) return { status: 200, data: { pending: [], version: 0 } };
      if (path === '/v1/account/profile' && !separateCustodian) return { status: 200, data: { id: accountId } };
      if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: MachinePublishedRowV1Schema.parse({
        id: machineId, managedMachineRef: null, metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, installationId: installationIdentity.installationId,
        access: { custodian: { accountId: custodianAccountId, displayName: 'Machine custodian' }, role: machineRole, resourceMode: 'plain', accessState: 'ready' },
      }) } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (preset && path === `${PROFILE_ROWS_ROUTE_V1}/reference-guard`) {
        return { status: 200, data: { status: 'ready', revision: preset.updatedAt } };
      }
      if (preset && (path === PROFILE_TRANSFER_ROUTE_V1 || path === `${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`)) {
        return { status: 200, data: { status: 'absent' } };
      }
      if (path === PROFILE_ROWS_ROUTE_V1 && preset) {
        profileReads++;
        const opened = guestPresetSession && requestOptions?.headers?.Authorization !== `Bearer ${credentials.token}`
          ? { ...preset, id: 'custodian-only-preset' } : preset;
        const record = ProfileRecordV1Schema.parse({ v: 1, id: opened.id, enabled: true,
          definition: { kind: 'inline', profile: opened }, secretBindings: {} });
        return { status: 200, data: ProfileRowsListResponseV1Schema.parse({ status: 'listed',
          rows: [{ id: record.id, revision: preset.updatedAt, content: sealProfileRecordContentV1({
            writePolicy: admitAccountWritePolicy({ mode: 'plain' }), mode: 'plain', material: null, record,
          }) }], nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: preset.updatedAt,
          transferControl: { status: 'absent' } }) };
      }
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [{ key: 'role-overrides', revision: 1,
        content: sealPromptLibraryContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }), mode: 'plain', material: null,
          record: { key: 'role-overrides', value: { v: 1, overrides: {} } } }) }] } };
      if (path === '/v4/connect/qualified/group') {
        expect(requestOptions?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
        expect(parseQualifiedConnectedAccountV4StructuredQueryValue(
          QualifiedConnectedAccountGroupRefSchema, new URL(String(url)).searchParams.get('group'))).toEqual(poolRef);
        // This guest fixture names a pool with no saved account on the Home.
        if (stoppedGuest) return { status: 404, data: { error: 'connect_group_not_found' } };
        const connectedAccountId = 'codex-account';
        return { status: 200, data: QualifiedConnectedAccountGroupResponseV4Schema.parse({ group: {
          v: 1, ref: poolRef, incarnation: 'codex-pool-fixture', displayName: 'Codex pool', policy: { v: 2 },
          activeConnectedAccountId: connectedAccountId, generation: 1, runtimeStateRevision: 1, state: { v: 1 },
          createdAt: 1, updatedAt: 1,
          members: [{ v: 1, connectedAccountId, state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 }],
        } }) };
      }
      return await readInstalledHome(url, requestOptions);
    });
    const snapshot = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false });
    if (!snapshot.scopeKey) throw new Error('detached-settings-unavailable');
    const catalog = await loadPromptLibraryCatalogV1({ mode: 'plain', material: null, readRows: async () =>
      PromptLibraryRowsListResponseV1Schema.parse((await axios.get(`${home}${PROMPT_LIBRARY_ROWS_ROUTE_V1}`)).data) });
    expect(commitActivePromptLibraryCatalog({ scopeKey: snapshot.scopeKey,
      lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), catalog })).toBe(true);
    const admit = (id = preset?.id ?? '') => materializeWorkflowAcceptedSnapshotV1({ definition: define(id),
      roleSelection: { settingsRoles: { [role.roleId]: role } },
      roleOverrides: [{ roleId: role.roleId, engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) } }],
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: bobWorkflow ? 'detached_run' : 'session' },
        ...(bobWorkflow ? { metadata: { title: 'Detached inspection' } } : {}),
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
        origin: { kind: 'direct', ...(stoppedGuest ? { originSessionId: sessionId } : {}),
          authenticatedStarterV1: { requestRef: 'detached-starter', requester: { serverId, accountId } } },
        authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        ...(presetCase || guestPresetSession ? { readLaunchProfile: async (id: string) => {
          const { visibleProfiles } = await runWithServerHttpBaseUrl(home, () => readAccountLaunchProfiles(settings, credentials));
          return visibleProfiles.find(profile => profile.id === id) ?? null;
        } } : {}) } });
    if (guestPresetSession) {
      // The same protected Machine accepts work on either path. Only the original requester may open its selected row.
      await expect(admit('custodian-only-preset')).resolves.toEqual({ ok: false,
        error: { code: 'target_unavailable', reason: 'profile_unavailable', blockId: 'guest-session' } });
    }
    const materialized = await admit();
    if (!materialized.ok) throw new Error(materialized.error.code);
    expect(materialized.snapshot.materializedLeaves).toMatchObject(guestPresetSession ? [
      { blockId: 'guest-session', executionTarget: { kind: 'session' }, selection: {
        agentTarget, profileId: preset?.id, codingPromptBehaviorOverrides: overrides,
      } },
    ] : [
      ...(stoppedGuest || bobWorkflow ? [] : [{ executionTarget: { kind: 'session' } }]),
      { executionTarget: { kind: 'detached_run' }, selection: { agentTarget, connectedServices: bobWorkflow ? null : pool,
        ...authoredPresetSelection, ...(presetCase ? { codingPromptBehaviorOverrides: overrides ?? {} } : {}) } },
    ]);
    const requesterWorkAttributionV1 = { serverId, accountId, machineId, installationId: installationIdentity.installationId };
    const acceptedBinding = { v: 1 as const, purpose: 'accepted_snapshot' as const, accountId, runId };
    const sealed = sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: acceptedBinding, acceptedSnapshot: materialized.snapshot });
    let acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealed);
    if (bobWorkflow) {
      if (sealed.t !== 'plain' || !sealed.v || typeof sealed.v !== 'object' || Array.isArray(sealed.v)) {
        throw new Error('Missing canonical plain Workflow payload');
      }
      // A newer storage writer's display metadata is not the held Machine admission.
      const persisted = { ...sealed, v: { ...sealed.v, content: {
        ...materialized.snapshot, metadata: { ...materialized.snapshot.metadata,
          requesterWorkAttributionV1: { ...requesterWorkAttributionV1, accountId: 'alice', machineId: 'authored-decoy-machine' },
        },
      } } };
      expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', binding: acceptedBinding, envelope: persisted }))
        .toEqual({ kind: 'available', content: materialized.snapshot });
      acceptedEnvelope = JSON.stringify(persisted);
    }
    if (preset) {
      expect(profileReads).toBeGreaterThan(0);
      preset = LaunchProfileV2Schema.parse({ ...preset, updatedAt: 2,
        codingPromptBehaviorOverrides: { responseOptions: 'agent' } });
      const edited = await admit();
      if (!edited.ok) throw new Error(JSON.stringify(edited.error));
      expect(edited.snapshot.materializedLeaves.at(-1)?.selection.codingPromptBehaviorOverrides)
        .toEqual({ responseOptions: 'agent' });
    }
    const profileReadsAfterAdmission = profileReads;
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, requestOptions) => {
      if (new URL(String(url)).pathname === '/v1/artifacts/read') return artifactReadResponse(body, () => null);
      if (new URL(String(url)).pathname === '/v3/automations/runs/workflow-storage') {
        return { status: 200, data: await storage.execute(body as WorkflowRunStorageTestkitOperation) };
      }
      return await writeInstalledHome(url, body, requestOptions);
    });
    const nativeRequests: string[] = [];
    let scopedCapabilityReads = 0;
    const requesterIdentities: ReturnType<typeof selectHostRequesterExecutionIdentity>[] = [];
    const receiverRefusals: string[] = [];
    // Home relays the coordinator's actual requester-scoped call to the installed
    // Machine capability handler. The requester currentness fixture uses this same socket server.
    const installCapabilityRelay = (peer: Socket) => {
      peer.on(SOCKET_RPC_EVENTS.CALL, (packet: SocketRpcRequestPayload, acknowledge: (response: unknown) => void) => {
        if (packet.method !== `${machineId}:${RPC_METHODS.CAPABILITIES_DESCRIBE}`) {
          acknowledge({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, error: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE });
          return;
        }
        if (peer.handshake.auth.token !== credentials.token) {
          acknowledge({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: RPC_ERROR_MESSAGES.FORBIDDEN });
          return;
        }
        scopedCapabilityReads++;
        void receiver.handleRequest({ ...packet, callerAuthority: 'account_automation', machineAdmission: {
          actorAccountId: accountId, custodianAccountId, machineId,
          installationId: installationIdentity.installationId, role: machineRole, encryptionMode: 'plain',
        } }, result => acknowledge({ ok: true, result }), 'authenticated_home_socket');
      });
    };
    installed.f.channel.server.on('connection', installCapabilityRelay);
    onTestFinished(() => { installed.f.channel.server.off('connection', installCapabilityRelay); });
    let nativeRunId: string | undefined;
    transport = createWorkflowRunMachineTransport({ runId, credentials,
      requesterWorkAttributionV1: binding === 'misbound'
        ? { ...requesterWorkAttributionV1, installationId: 'different-installation' } : requesterWorkAttributionV1,
      boundary: { serverId, serverHttpBaseUrl: home, happyHomeDir: directory,
        getObservedServerIdentityId: async () => binding === 'missing-home' ? null : homeId },
      machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId,
        installationId: installationIdentity.installationId, role: machineRole, encryptionMode: 'plain' },
      isCurrent: async () => installed.f.isHomeCurrent(),
      ...(separateCustodian ? { signal: observation.signal } : {}),
      transport: { machineId, invoke: async (method, input, options) => {
        nativeRequests.push(method);
        // Describe may take the installed Machine's direct transport. Observe
        // the production receiver's requester context on that route as well.
        if (method === RPC_METHODS.CAPABILITIES_DESCRIBE && (bobWorkflow || presetCase)) {
          expect(options?.rpcContext?.machineAdmission).toMatchObject({
            actorAccountId: accountId, custodianAccountId, machineId,
          });
          expect(options?.rpcContext?.requesterSessionBootstrap?.attribution).toEqual(requesterWorkAttributionV1);
          scopedCapabilityReads++;
        }
        if (method === SESSION_RPC_METHODS.EXECUTION_RUN_START) {
          expect(input).toMatchObject({ backendTarget: agentTarget, connectedServices: bobWorkflow ? null : pool, cwd: directory,
            ...(presetCase ? { launchProfileId: authoredPresetSelection.profileId,
              codingPromptBehaviorOverrides: overrides ?? {} } : {}) });
          const requester = options?.rpcContext?.requesterSessionBootstrap;
          requesterIdentities.push(selectHostRequesterExecutionIdentity({
            sessionRequester: requester?.attribution,
            sessionRequesterHomeServerIdentityId: requester?.homeServerIdentityId,
            hostHomeServerIdentityId: homeId, sessionCustodianAccountId: custodianAccountId,
          }));
        }
        const response = await receiver.invokeLocal(method, input, options);
        if (bobWorkflow && method === SESSION_RPC_METHODS.EXECUTION_RUN_START) {
          expect(response).toMatchObject({ runId: expect.any(String) });
          nativeRunId = ExecutionRunStartResponseSchema.parse(response).runId;
        }
        if (response && typeof response === 'object' && 'errorCode' in response && typeof response.errorCode === 'string') {
          receiverRefusals.push(response.errorCode);
        }
        return response;
      } } });
    const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId });
    const managedMachineAction = createDaemonManagedMachineActionAdapter({ credentials, machineId, serverId, serverBaseUrl: home,
      installationIdentity,
      resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
        serverUrl: home, resolveCurrentMachineId: () => machineId }),
      acquireRuntimeRegistryLease: async () => ({ registry: admitted!.registry, source: 'active', durableRevision: 1, release: async () => {} }),
      observeActionExecution: operations.observeExecution });
    const runtime = createProductionDaemonWorkflowRuntime({ credentials, accountId, serverId });
    const workflowStartup: unknown[] = [];
    const coordinate = runtime.createCoordinatorForMachine({ machineId, serverIdentityId: homeId, requesterWorkAttributionV1,
      ...(guestPresetSession ? { sessionStartup: async ({ request, actionAdmission }: Parameters<import('./sessionStepExecutor').WorkflowSessionStartup>[0]) => {
        // Boundary to the native startup operation. The coordinator and conversation owner built this request from the accepted leaf.
        workflowStartup.push({ requestAccountMatches: request.credentials.token === credentials.token,
          profileId: request.profileId, workspaceWrites: request.workspaceWrites, input: actionAdmission?.input,
          requester: actionAdmission?.context.requesterWorkAttributionV1 });
        return { sessionId };
      } } : {}),
      managedMachineAction,
      machineAdmissionTransport: async request => { sessionLocalId = request.localId;
        return { status: 'accepted', localId: request.localId }; },
      machineActionDirectTargetTransport: transport.transport,
      ...(stoppedGuest || presetCase || separateCustodian ? { resolveActionRequesterContext: transport.resolveActionRequesterContext } : {}) });
    const reopenProgress = (row: ReturnType<typeof storage.rows>[number]) =>
      openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'invocation_progress',
        accountId, runId, recordId: row.index.id, sequence: row.index.sequence,
        parentRecordId: row.index.parentRecordId, memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
        envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) });
    const coordinating = coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope, signal: observation.signal,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      ...(bobWorkflow ? { registerLiveWorkProducer(producer: LiveWorkProducerV1) {
        workflowProducer = producer;
        workflowOwners.notifyChanged();
        return () => { workflowProducer = undefined; workflowOwners.notifyChanged(); };
      } } : {}) });
    coordination = coordinating;
    void coordinating.catch(() => undefined);
    if (guestPresetSession) {
      const result = await coordinating;
      expect(result, JSON.stringify({ result, nativeRequests, receiverRefusals,
        progress: storage.rows().map(reopenProgress) })).toMatchObject({ state: 'succeeded' });
      expect(workflowStartup).toEqual([expect.objectContaining({ requestAccountMatches: true,
        profileId: preset?.id, workspaceWrites, input: expect.objectContaining({ profileId: preset?.id, configuration: expect.objectContaining({ workspaceWrites }),
          codingPromptBehaviorOverrides: overrides }), requester: requesterWorkAttributionV1 })]);
      return;
    }
    if (stoppedGuest) {
      await Promise.race([nativeOpened, coordinating]);
      finishNative?.();
      const result = await coordinating;
      expect(nativeRequests, JSON.stringify({ result, receiverRefusals })).toContain(SESSION_RPC_METHODS.EXECUTION_RUN_START);
      expect(requesterIdentities).toEqual([expect.objectContaining({ kind: 'isolated',
        requester: expect.objectContaining({ accountId }), separationRequired: true })]);
      expect(receiverRefusals).not.toContain('execution_run_target_unavailable');
      return;
    }
    if (ready) {
      await Promise.race([nativeOpened, coordinating.then(result => {
        throw new Error(`Detached leaf never reached native open: ${JSON.stringify({
          result, nativeRequests, receiverRefusals, progress: storage.rows().map(row => reopenProgress(row)),
        })}`);
      })]);
      if (bobWorkflow) {
        expect(scopedCapabilityReads).toBeGreaterThan(0);
        expect(receiverRefusals).not.toContain('execution_run_target_unavailable');
        const snapshot = await vi.waitFor(async () => {
          expect(nativeRunId).toEqual(expect.any(String));
          const observed = await inventory.read();
          expect(observed).toEqual({ coverage: 'complete', items: [
            { category: 'execution_run', ownerRef: nativeRunId, attribution: requesterWorkAttributionV1, state: 'active' },
            { category: 'workflow_run', ownerRef: runId, attribution: requesterWorkAttributionV1, state: 'active' },
          ] });
          return observed;
        });
        expect(projectMachineWorkSummary({ inventory: snapshot, target: requesterWorkAttributionV1,
          custodianAccountId, requesterIdentities: new Map([['bob', { accountId: 'bob', displayName: 'Bob' }]]) }))
          .toEqual({ kind: 'current', requesters: [{ accountId: 'bob', displayName: 'Bob', sessions: 0, tasks: 2, terminals: 0 }] });
      }
      finishNative!();
    }
    const result = await coordinating;
    const steps = storage.rows().filter(row => {
      const opened = reopenProgress(row);
      expect(opened.kind).toBe('available');
      if (opened.kind !== 'available') throw new Error('detached_stored_progress_unavailable');
      return opened.content.blockKind === 'step';
    });
    if (!ready) {
      expect(result).toMatchObject({ state: 'interrupted' });
      expect(nativeOpens).toBe(0);
      expect(materializations).toBe(0);
      if (binding === 'missing-home') {
        expect(nativeRequests.filter(method => method === SESSION_RPC_METHODS.EXECUTION_RUN_START)).toEqual([]);
      }
      expect(steps.map(row => row.index.lifecycle)).toEqual(['completed', 'failed']);
      const row = steps[1]!;
      expect(reopenProgress(row))
        .toMatchObject({ kind: 'available', content: { reason: { code: 'project_requester_credentials_unavailable',
          message: WORKFLOW_REQUESTER_UNAVAILABLE_MESSAGE } } });
    } else {
      expect(requesterIdentities).toEqual([expect.objectContaining({ kind: 'isolated', separationRequired: bobWorkflow })]);
      expect(result, JSON.stringify({ result, receiverRefusals, steps: steps.map(row => row.index) })).toMatchObject({ state: 'succeeded' });
      expect(nativeRequests.filter(method => method === SESSION_RPC_METHODS.EXECUTION_RUN_START)).toHaveLength(1);
      expect(nativeOpens).toBe(1);
      expect(materializations).toBe(1);
      expect(steps.map(row => row.index.lifecycle)).toEqual(bobWorkflow ? ['completed'] : ['completed', 'completed']);
      if (presetCase) {
        expect(scopedCapabilityReads).toBeGreaterThan(0);
        // The Run's start reads the Preset once more, for its environment values.
        expect(profileReads).toBe(profileReadsAfterAdmission + 1);
        expect(reopenProgress(steps[1]!)).toMatchObject({ kind: 'available', content: { execution: {
          kind: 'detached_run', runId: expect.any(String),
          runtimeSelection: { ...authoredPresetSelection, codingPromptBehaviorOverrides: overrides ?? {} },
        } } });
      }
    }
  });
});

describe('production FIN managed Action composition', () => {
  let releaseHome = () => {};
  afterEach(() => { releaseHome(); vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });
  it('executes an accepted controller-bound Stop through the installed managed Action and operation owners', async () => {
    const accountId = 'fin-owner';
    const machineId = 'controller';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const homeId = 'srv_fin_managed';
    const home = 'http://127.0.0.1:43187';
    releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
    const serverId = configuration.activeServerId;
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    // The observed Account explicitly allows this agent-surface power Action.
    // Default Ask is tested at its own real Artifact/review boundary elsewhere.
    const accountSettings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1, actions: {},
      approvalWaivedSurfaces: { 'machines.managed.power.set': ['agent'] } } });
    const signing = nacl.sign.keyPair();
    const controller = { machineId, installationId: 'installation' };
    // Workspace inspection uses the real daemon-applied runtime and built-in
    // SCM catalog. No plugin owns this ordinary temporary-directory workspace.
    const workspaceRuntime = await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: () =>
      resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }) });
    await workspaceRuntime.release();
    let machine = ManagedMachineV1Schema.parse({ id: 'managed', homeId, custodianAccountId: accountId, controller,
      launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
      resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
      allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1,
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    const effects: string[] = [];
    const native = nativeFixture({ privateNative: true, supportedIntents: ['stop'], onNativeRole: role => { effects.push(role); },
      nativeRoleResults: { inspect: { observedAt: Date.now(), availability: 'present', power: 'stopped', storage: 'retained' } } });
    const unavailable = async (): Promise<never> => { throw new Error('Unexpected credential materialization'); };
    const authority = createManagedProviderOperationAuthority({ materializationBaseDir: tmpdir(),
      purposeBindingOwner: createConnectedAccountPurposeBindingOwner({ store: { read: async () => ({ v: 1, bindings: [] }),
        update: unavailable, subscribe: () => ({ dispose() {} }) }, selectTarget: unavailable, resolveTarget: unavailable,
        materializeAccount: unavailable, projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable }),
      requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
      createRedactionLease: () => ({ add() {}, close() {} }) });
    const savedHome = await seedTestServerProfile({ id: serverId, serverUrl: home, homeId });
    onTestFinished(() => removeTestServerProfile(savedHome));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: homeId } } })), { status: 200 }));
    mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'machines', actionId: 'machines.list', input: {} },
      { kind: 'action', id: 'stop',
      actionId: 'machines.managed.power.set', input: { homeId: { kind: 'literal', value: homeId }, managedId: { kind: 'literal', value: machine.id },
        intent: { kind: 'literal', value: 'stop' }, when: { kind: 'literal', value: 'now' }, expectedRevision: { kind: 'literal', value: 1 } } }] };
    const spec = getActionSpec('machines.managed.power.set');
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: { startedBy: 'user', definition,
        authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, inputs: {}, machineId,
        materializedLeaves: [{ sourceKey: '$root', blockId: 'machines', kind: 'action', actionId: 'machines.list', selection: {},
          executionTarget: { kind: 'detached_run' }, authoredWorkspace: { kind: 'inherit' }, actionInput: {}, actionContract: {
            inputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(getActionSpec('machines.list').inputSchema, { target: 'draft-7' })),
            outputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(getActionSpec('machines.list').outputSchema!, { target: 'draft-7' })) } },
          { sourceKey: '$root', blockId: 'stop', kind: 'action', actionId: 'machines.managed.power.set', selection: {},
          executionTarget: { kind: 'detached_run' }, authoredWorkspace: { kind: 'inherit' }, actionInput: {}, actionContract: {
            inputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(spec.inputSchema, { target: 'draft-7' })),
            outputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(spec.outputSchema!, { target: 'draft-7' })) } }],
        source: { kind: 'inline' }, executionTarget: { kind: 'detached_run' }, workspaceTarget: { project: { machineId, directory: tmpdir(), checkoutRootPath: tmpdir() } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' } } }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const unreachableRequests: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const target = new URL(String(url));
      if (target.origin !== home) {
        unreachableRequests.push(target.pathname);
        throw new Error('Configured workflow endpoint is unreachable');
      }
      const path = target.pathname;
      if (path === '/v1/machines') return { status: 200, data: [] };
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: accountSettings }, version: 1 } };
      if (path === '/v1/artifacts') return { status: 200, data: [] };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [{ key: 'role-overrides', revision: 1,
        content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } }] } };
      throw new Error(`Unexpected FIN HTTP read ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      const target = new URL(String(url));
      if (target.origin !== home) throw new Error('Configured workflow endpoint is unreachable');
      const path = target.pathname;
      if (path === '/v3/automations/runs/workflow-storage') return { status: 200, data: await storage.execute(body as WorkflowRunStorageTestkitOperation) };
      if (path === '/v1/machines/managed/actions/get') return { status: 200, data: machine };
      if (path.endsWith('/execution-authorization')) {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        expect(request.workflowActionOrigin).toMatchObject({ runId, requestId: request.envelope.requestId });
        expect(path).toBe('/v1/actions/machines.managed.power.set/execution-authorization');
        expect(request.envelope.requestId).toEqual(expect.stringContaining(`${runId}/`));
        return { status: 200, data: { v: 1, token: 'home-issued-fin', binding: { accountId, custodianAccountId: accountId,
          authentication: { kind: 'terminal', tokenEpoch: 0 }, accountEncryptionMode: 'plain', serverIdentityId: homeId,
          machineId, installationId: controller.installationId, actionId: 'machines.managed.power.set', requestId: request.envelope.requestId,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope), target: request.envelope.target,
          workflowActionOrigin: request.workflowActionOrigin } } };
      }
      if (path.endsWith('/verify')) return { status: 200, data: { ok: true } };
      if (path.endsWith('/admit-control')) return { status: 200, data: { machine, replayed: false } };
      if (path.endsWith('/submit-intent')) {
        if (!body || typeof body !== 'object' || !('requestId' in body) || typeof body.requestId !== 'string') throw new Error('Invalid native submission');
        machine = { ...machine, submittedNativeEffect: { intentRevision: 1, requestId: body.requestId, intent: 'stop', controller } };
        return { status: 200, data: { machine, submitted: true } };
      }
      if (path.endsWith('/report-intent')) {
        if (!body || typeof body !== 'object' || !('observation' in body)) throw new Error('Missing native power observation');
        // Home persists the native observation before retiring submission custody.
        machine = ManagedMachineV1Schema.parse({ ...machine, submittedNativeEffect: undefined, observation: body.observation });
        return { status: 200, data: { machine } };
      }
      if (path.endsWith('/context')) return { status: 200, data: { machine, requestId: 'retained' } };
      if (path.endsWith('/current')) return { status: 200, data: { machine } };
      throw new Error(`Unexpected FIN HTTP mutation ${path}`);
    });
    const settings = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false });
    if (!settings.scopeKey) throw new Error('FIN fixture has no authenticated Account settings scope');
    const catalog = await loadPromptLibraryCatalogV1({ mode: 'plain', material: null, readRows: async () =>
      PromptLibraryRowsListResponseV1Schema.parse((await axios.get(`${home}${PROMPT_LIBRARY_ROWS_ROUTE_V1}`)).data) });
    expect(commitActivePromptLibraryCatalog({ scopeKey: settings.scopeKey,
      lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), catalog })).toBe(true);
    bindApiSessionSocketMock(mocks.io, createApiSessionSocketStub());
    const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId, generateOperationId: () => 'fin-native' });
    const adapter = createDaemonManagedMachineActionAdapter({ credentials, machineId, serverId, serverBaseUrl: home,
      installationIdentity: { installationId: controller.installationId, privateKey: signing.secretKey }, managedProviderOperationAuthority: authority,
      resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({ serverUrl: home, resolveCurrentMachineId: () => machineId }),
      acquireRuntimeRegistryLease: async () => ({ registry: native.runtimeRegistry, source: 'active', durableRevision: 1, release: async () => {} }),
      observeActionExecution: operations.observeExecution });
    const runtime = createProductionDaemonWorkflowRuntime({ credentials, accountId, serverId });
    const coordinate = runtime.createCoordinatorForMachine({ machineId,
      managedMachineAction: adapter, machineAdmissionTransport: unavailable,
      machineActionDirectTargetTransport: { machineId, invoke: unavailable } });
    const outcome = await coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
    const progress = storage.rows().map(row => ({ index: row.index,
      opened: openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
          sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
          memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
        envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) }) }));
    const observedOperation = await operations.handlers.getV2({ operationId: 'fin-native' });
    expect(unreachableRequests).toEqual([]);
    expect(outcome, JSON.stringify({ outcome, run: storage.run(), progress, observedOperation })).toMatchObject({ state: 'succeeded' });
    const settled = await operations.handlers.getV2({ operationId: 'fin-native', waitForTerminal: true });
    expect(settled, JSON.stringify(settled)).toMatchObject({ kind: 'found', operation: { state: 'succeeded' } });
    expect(effects).toContain('power');
  });
});

describe('production daemon scheduled service command operation', () => {
  let releaseHome = () => {};
  afterEach(() => { releaseHome(); vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

  it.each(['automatic', 'ask', 'foreign-use', 'foreign-manage', 'foreign-revoked', 'foreign-missing-role', 'approved-trigger'] as const)('keeps unattended service execution under the installed operation owner (%s)', async policy => {
    const accountId = 'scheduled-service-owner', machineId = 'scheduled-worker';
    const custodianAccountId = policy.startsWith('foreign-') ? 'machine-custodian' : accountId;
    const installationId = 'scheduled-service-installation';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const home = 'http://127.0.0.1:43187', homeId = 'srv_scheduled_service';
    const serverId = configuration.activeServerId;
    releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
    const root = await createTempDir('workflow-service-operation-');
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    const accountSettings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1,
      // A trigger's own Run asks only where the person chose Ask first.
      actions: policy === 'ask' ? { 'machines.services.exec': { approvalRequiredSurfaces: ['agent'] } } : {},
      ...(policy === 'automatic' || policy.startsWith('foreign-')
        ? { approvalWaivedSurfaces: { 'machines.services.exec': ['agent'] } } : {}),
    } });
    // A legacy grant re-read would observe this projection and strand a
    // previously admitted requester when the grant has been withdrawn.
    const publishedMachine = MachinePublishedRowV1Schema.parse({ id: machineId, managedMachineRef: null,
      metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
      storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, installationId,
      access: { custodian: { accountId: custodianAccountId, displayName: 'Machine custodian' },
        role: policy === 'foreign-use' ? 'use' : 'manage', resourceMode: 'plain', accessState: 'ready' } });
    const savedHome = await seedTestServerProfile({ id: serverId, serverUrl: home, homeId });
    onTestFinished(() => removeTestServerProfile(savedHome));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: homeId } } })), { status: 200 }));
    mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    const runtimeFixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
    let launches = 0;
    let releaseNative!: () => void;
    let nativeOpened!: () => void;
    const opened = new Promise<void>(resolve => { nativeOpened = resolve; });
    const settle = new Promise<void>(resolve => { releaseNative = resolve; });
    const redaction = createProviderRedactionLease({ values: [] });
    onTestFinished(async () => {
      releaseNative();
      await runtimeFixture.registry.projectManagedServices.retireMachineServices({ serverId, machineId });
      await runtimeFixture.dispose();
      redaction.close(); await removeTempDir(root);
    });
    const service = await runtimeFixture.registry.projectManagedServices.superviseMachine({ serverId, machineId,
      watch: { v: 1, watchId: 'scheduled-service', name: 'Scheduled service', adapter: { pluginId: 'example.native', localId: 'service' },
        nativeResourceId: 'scheduled-service', lifecyclePurpose: 'deployment' },
      isCurrent: () => true, releaseObservation: async () => {}, lifecycle: {
        async inspect() { return { phase: 'running', readiness: 'not_reported', endpoint: null }; },
        async stop() { return { status: 'stopped' }; },
      },
      // Native launch is the system boundary. Service selection, operation/native
      // admission, redaction and physical process settlement remain real.
      launchServiceExec: async request => {
        expect(request).toEqual({ kind: 'command', argv: ['fixture-command'] });
        launches++; nativeOpened(); await settle;
        return { command: process.execPath, args: ['-e', 'process.stdout.write("scheduled service output")'],
          cwd: root, env: {}, secretRedactionLease: redaction, release() {} };
      },
    });
    const input = { serverId: homeId, machineId, target: { kind: 'current', serviceId: service.serviceId,
      expectedGeneration: service.instanceId }, mode: 'exec', argv: ['fixture-command'] };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'job',
      actionId: 'machines.services.exec', input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal', value }])) }] };
    const spec = getActionSpec('machines.services.exec');
    const occurredAt = Date.parse('2026-11-12T15:54:00.000Z');
    const triggerId = AutomationTriggerIdSchema.parse('every-two-minutes');
    const cause = {
      kind: 'trigger' as const, triggerId, triggerRevision: 1, triggerKind: 'schedule' as const,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: occurredAt } }),
      occurredAt, evidence: { scheduledFor: occurredAt } };
    AutomationRunCauseSchema.parse(cause);
    const origin = { kind: 'automation' as const, automationId: 'scheduled-service-automation', cause };
    const approvedOperation = policy === 'approved-trigger'
      ? await prepareWorkflowApprovedOperation({ parent: { actionId: 'workflow.trigger.add', input: z.record(z.string(), StrictJsonValueSchema).parse({
        target: { kind: 'inline', definition }, project: { machineId, directory: root },
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 120_000, scheduleExpr: null, timezone: null } },
        actionApproval: 'automatic',
      }) }, steps: [{ actionId: 'machines.services.exec', input }],
      context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: accountId,
        serverId, actionRequestId: 'save-service-schedule' }, nativeAccount: { accountId, serverId, isCurrent: async () => true } })
      : undefined;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: WorkflowAcceptedSnapshotV1Schema.parse({ startedBy: 'user', definition,
        ...(approvedOperation ? { approvedOperation } : {}),
        authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, inputs: {}, machineId,
        materializedLeaves: [{ sourceKey: '$root', blockId: 'job', kind: 'action', actionId: 'machines.services.exec', selection: {},
          executionTarget: { kind: 'detached_run' }, authoredWorkspace: { kind: 'inherit' }, actionInput: input, actionContract: {
            inputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(spec.inputSchema, { target: 'draft-7' })),
            outputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(spec.outputSchema!, { target: 'draft-7' })) } }],
        source: { kind: 'inline' }, executionTarget: { kind: 'detached_run' }, workspaceTarget: {
          project: { machineId, directory: root, checkoutRootPath: root } },
        origin: { kind: 'direct', authenticatedStarterV1: { requestRef: runId,
          requester: { serverId: homeId, accountId } }, actionPolicy: { authority: 'account_automation' } },
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }) }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin, acceptedEnvelope });
    WorkflowRunSummaryV1Schema.parse(storage.run());
    let machineAccessReads = 0;
    const unhandledHttp: string[] = [];
    const artifacts = new Map<string, Record<string, unknown>>();
    let publishApproval!: (artifactId: string) => void;
    const approvalPublished = new Promise<string>(resolve => { publishApproval = resolve; });
    vi.spyOn(axios, 'request').mockImplementation(async request => {
      if (request.method === 'GET' && new URL(request.url!).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      // Admission already carried the trigger's saved consent: reading the trigger again is an unexpected request.
      unhandledHttp.push(`${request.method} ${new URL(request.url!).pathname}`);
      throw new Error('Unexpected scheduled trigger HTTP request');
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === `/v1/machines/${machineId}`) {
        machineAccessReads++;
        if (policy === 'foreign-revoked') return { status: 404, data: { error: 'Machine not found' } };
        return { status: 200, data: { machine: publishedMachine } };
      }
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: AccountEncryptionCurrentnessResponseSchema.parse({
        mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }) };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: accountSettings }, version: 1 } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), [...artifacts.values()]) };
      if (path.startsWith('/v1/artifacts/')) {
        const artifact = artifacts.get(path.split('/').at(-1)!);
        return artifact ? { status: 200, data: artifact } : { status: 404, data: { error: 'Artifact not found' } };
      }
      if (path === SESSION_FOLLOW_HTTP_PATHS_V1.otherSource) return { status: 200,
        data: ListAccountSessionFollowsResponseV1Schema.parse({ follows: [] }) };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [{ key: 'role-overrides', revision: 1,
        content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } }] } };
      // The finished Run's notice asks for the channels of the person it belongs to.
      if (path === NOTIFICATION_CHANNELS_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
      unhandledHttp.push(`GET ${path}`);
      throw new Error(`Unexpected scheduled service HTTP read ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v3/automations/runs/workflow-storage') return { status: 200, data: await storage.execute(body as WorkflowRunStorageTestkitOperation) };
      if (path === '/v1/artifacts/read') return artifactReadResponse(body, id => {
        const artifact = artifacts.get(id);
        return artifact ? { ...artifact, id } : null;
      });
      if (path === '/v1/artifacts' && body && typeof body === 'object' && 'id' in body && typeof body.id === 'string') {
        artifacts.set(body.id, { ...body, id: body.id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        publishApproval(body.id);
        return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
      }
      unhandledHttp.push(`POST ${path}`);
      throw new Error(`Unexpected scheduled service HTTP mutation ${path}`);
    });
    const settings = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false });
    if (!settings.scopeKey) throw new Error('Missing scheduled service Account settings scope');
    const catalog = await loadPromptLibraryCatalogV1({ mode: 'plain', material: null, readRows: async () =>
      PromptLibraryRowsListResponseV1Schema.parse((await axios.get(`${home}${PROMPT_LIBRARY_ROWS_ROUTE_V1}`)).data) });
    expect(commitActivePromptLibraryCatalog({ scopeKey: settings.scopeKey,
      lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), catalog })).toBe(true);
    bindApiSessionSocketMock(mocks.io, createApiSessionSocketStub());
    const operations = createHostActionOperationRuntime({ machineId, serverId, custodyBinding: { serverId, installationId },
      resolveAccountId: async () => custodianAccountId,
      generateOperationId: () => 'scheduled-service-operation' });
    const unavailable = async (): Promise<never> => { throw new Error('Scheduled local service must not re-enter Machine RPC'); };
    const requesterWorkAttributionV1 = { serverId, accountId, machineId, installationId };
    const transportInput = { runId, credentials, requesterWorkAttributionV1, isCurrent: async () => true,
      machineAdmission: policy === 'foreign-missing-role' ? undefined : {
        actorAccountId: accountId, custodianAccountId, machineId, installationId,
        role: policy === 'foreign-use' ? 'use' as const : 'manage' as const, encryptionMode: 'plain' as const },
      boundary: { serverId, serverHttpBaseUrl: home, happyHomeDir: root, getObservedServerIdentityId: () => homeId },
      transport: { machineId, invoke: async (method: string, request: unknown,
        options?: Parameters<import('@/session/actions/createCliActionDeps').MachineActionDirectTargetTransport['invoke']>[2]) => {
        if (method === 'actionOperation.get.v2') return operations.handlers.getV2(request, options?.rpcContext);
        return unavailable();
      } },
      runActionOperation: (request: Parameters<typeof operations.runActionOperation>[0]) => {
        expect(request.context).toMatchObject({ authority: 'account_automation', surface: 'agent',
          requesterSessionBootstrap: { attribution: requesterWorkAttributionV1 },
          actionCaller: { kind: 'workflowRun', runId }, actionRequestId: expect.stringMatching(new RegExp(`^${runId}/.+/0$`)) });
        return operations.runActionOperation(request);
      } };
    const workflowTransport = createWorkflowRunMachineTransport(transportInput);
    const savedSecretOperationContext = await workflowTransport.resolveSavedSecretOperationContext();
    if (!savedSecretOperationContext) throw new Error('Missing captured scheduled requester');
    const coordinatorInput = { ...workflowTransport, machineId, serverIdentityId: homeId, machineAdmissionTransport: unavailable,
      requesterWorkAttributionV1, savedSecretOperationContext, machineActionDirectTargetTransport: workflowTransport.transport };
    const coordinate = createProductionDaemonWorkflowRuntime({ credentials, accountId, serverId }).createCoordinatorForMachine(coordinatorInput);
    const abort = new AbortController();
    const coordinating = coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope, signal: abort.signal,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
    try {
      if (policy === 'foreign-use' || policy === 'foreign-missing-role') {
        await Promise.race([opened, coordinating]);
        expect(launches).toBe(0);
        expect(await coordinating).toMatchObject({ state: 'interrupted', reason: 'access_denied' });
        expect(storage.calls).toContainEqual(expect.objectContaining({
          operation: 'transition', state: 'interrupted', errorCode: 'access_denied',
        }));
        const failedLeaves = storage.rows().filter(row => row.index.parentRecordId !== null);
        expect(failedLeaves).toMatchObject([{ index: { lifecycle: 'failed' } }]);
        expect(failedLeaves.map(row => openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
            sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
            memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
          envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) })))
          .toMatchObject([{ kind: 'available', content: { invocationPath: { blockId: 'job' }, reason: { code: 'access_denied' } } }]);
        expect(await workflowTransport.transport.invoke('actionOperation.get.v2', {
          operationId: 'scheduled-service-operation', waitForTerminal: true,
        })).toMatchObject({ kind: 'found', operation: { state: 'failed', error: { errorCode: 'access_denied' } } });
        expect(artifacts.size).toBe(0);
      } else if (policy !== 'ask') {
        await Promise.race([opened, coordinating.then(outcome => {
          throw new Error(`Scheduled service never reached native execution: ${JSON.stringify({ outcome, rows: storage.rows() })}`);
        })]);
        expect(machineAccessReads).toBe(0);
        expect(storage.run().state).toBe('running');
        expect(await workflowTransport.transport.invoke('actionOperation.get.v2', { operationId: 'scheduled-service-operation' })).toMatchObject({
          kind: 'found', operation: { actionId: 'machines.services.exec', state: 'running' } });
        if (policy === 'foreign-manage') expect(await operations.handlers.getV2({ operationId: 'scheduled-service-operation' }))
          .toMatchObject({ kind: 'not_found' });
        releaseNative();
        expect(await coordinating).toMatchObject({ state: 'succeeded' });
        expect(await workflowTransport.transport.invoke('actionOperation.get.v2', { operationId: 'scheduled-service-operation', waitForTerminal: true })).toMatchObject({
          kind: 'found', operation: { state: 'succeeded', result: { exitCode: 0, stdout: 'scheduled service output' } } });
        expect(launches).toBe(1);
        expect(artifacts.size).toBe(0);
      } else {
        const artifactId = await Promise.race([approvalPublished, coordinating.then(outcome => {
          throw new Error(`Scheduled service did not publish its required approval: ${JSON.stringify({ outcome, unhandledHttp })}`);
        })]);
        expect(await createCliApprovalsArtifactStore({ credentials }).approvalsGet({ artifactId })).toMatchObject({
          v: 2, actionId: 'machines.services.exec', requestedSurface: 'agent', status: 'open' });
        expect(artifacts.size).toBe(1);
        expect(launches).toBe(0);
        expect((await operations.handlers.listV2({})).items).toEqual([]);
      }
      // The assignment was admitted before this transport opened. Execution
      // and observation never request Machine permissions again.
      expect(machineAccessReads).toBe(0);
      expect(unhandledHttp).toEqual([]);
    } finally {
      releaseNative();
      abort.abort();
      await coordinating.catch(() => {});
      await workflowTransport.dispose();
    }
  });
});

describe('production daemon Workflow policy-only context preparation', () => {
  let releaseHome = () => {};
  let inventoryFixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
  beforeEach(() => { resetInMemoryAccountSettingsContextForTests(); });
  afterEach(() => { releaseHome(); vi.restoreAllMocks(); vi.unstubAllEnvs(); reloadConfiguration(); resetInMemoryAccountSettingsContextForTests(); });
  afterAll(async () => {
    if (!inventoryFixture) return;
    await inventoryFixture.dispose();
    await removeTempDir(inventoryFixture.happyHomeDir);
  });

  it.runIf(process.platform !== 'win32').each(['owner', 'member', 'wrong-home'] as const)(
    'materializes its own Machine\'s inventory with the claim\'s admission and no connection (%s)', async scenario => {
    // One admitted daemon publication serves consecutive requester contexts.
    // Do not retire and replace the singleton's physical source between actors.
    const root = inventoryFixture?.happyHomeDir ?? await createTempDir('workflow-native-inventory-');
    vi.stubEnv('HAPPIER_HOME_DIR', root);
    reloadConfiguration();
    const pluginId = 'acme.workflow-inventory';
    const accountId = 'workflow-owner';
    const machineId = 'workflow-machine';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const home = 'http://127.0.0.1:43187';
    releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
    const executable = join(root, `workflow-fixture-${scenario}`);
    await writeFile(executable, `#!${process.execPath}\nconsole.log('1.2.3');\n`, { mode: 0o700 });
    const fixture = inventoryFixture ??= await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      happyHomeDir: root, plugins: [{ manifest: createPluginManifestV2Fixture({ id: pluginId,
        contributes: { agents: [{ id: 'agent', title: 'Workflow inventory fixture', runtime: { kind: 'custom' }, primary: 'sessions',
          cli: { executable: { binaryName: 'workflow-fixture', sourcePreference: 'system-first',
            acceptsJavaScriptFileOverride: true, knownUserBinDirSuffixes: null },
            install: { manual: { kind: 'none' } }, auth: { support: 'unsupported', loginLaunches: [] } },
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }] } }),
      files: {
        'agent.mjs': 'export async function createAgent() { throw new Error("No Session is created by inventory preparation"); }',
        'daemon.mjs': `import { createAgent } from './agent.mjs';
          export function activate(api) {
            api.agents.register('agent', createAgent, {
              sessionRunnerFactory: { module: './agent.mjs', export: 'createAgent', runtimeApiVersion: 1 },
            });
          }`,
      } }] });
    const agent = fixture.registry.contributes.agents.find(entry => entry.pluginId === pluginId);
    if (!agent) throw new Error('Missing actual admitted Workflow Agent');
    vi.stubEnv(resolveAgentCliOverrideEnvKey(agent.id), executable);
    // Each scenario installs a distinct native fixture; invalidate the prior CLI snapshot.
    invalidateCliSnapshots();
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
    // MACH-ISO-APPLY-SETTLE 2026-11-07 04:14 RULING: explicit Off
    // selects daemon placement through the real stored Machine policy reader.
    const machineClient = new ApiMachineClient(credentials.token, { id: machineId, encryptionMode: 'plain',
      metadataVersion: 1, daemonStateVersion: 0, daemonState: null,
      metadata: { host: 'fixture', platform: process.platform, happyCliVersion: 'fixture', homeDir: root,
        happyHomeDir: root, agentIsolation: { enabled: false } } });
    onTestFinished(() => machineClient.shutdown());
    const manager = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain',
      authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId,
        resolveCustodianAccountId: async () => accountId, resolveInstallationId: () => 'installation',
        resolveHomeServerIdentityId: async () => 'srv_workflow_home', verifyMachineAdmission: async () => scenario !== 'wrong-home' }) });
    registerCapabilitiesHandlers(manager, { filesystemEffectAdmission: createFilesystemEffectAdmission({
      readAgentIsolation: () => ({ ...machineClient.getAgentIsolationSnapshot(), workspaceRoots: [] }),
      resolveHomeServerIdentityId: async () => 'srv_workflow_home' }) });
    registerDaemonContributionRegistryProjectionHandler(manager);
    const machineAdmission = { actorAccountId: scenario === 'member' ? 'member' : accountId, custodianAccountId: accountId,
      machineId, installationId: 'installation', role: scenario === 'member' ? 'use' : 'manage', encryptionMode: 'plain' } satisfies NonNullable<RpcRequest['machineAdmission']>;
    let inventoryFacts: Record<string, unknown> | undefined;
    mocks.io.mockClear();
    const settings = AccountSettingsSchema.parse({});
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ version: 1, settingsVersion: 1 }) };
      }
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: settings }, version: 1 } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [{ key: 'role-overrides', revision: 1,
        content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } }] } };
      if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: { id: machineId,
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } } };
      throw new Error(`Unexpected Workflow inventory HTTP: ${path}`);
    });
    let accepted = false;
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' } });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      if (new URL(String(url)).pathname === '/v3/automations/runs/workflow-storage') {
        if (body && typeof body === 'object' && 'operation' in body && body.operation === 'accepted-snapshot.resolve') {
          accepted = true;
          throw new Error('Stop at the external accepted-snapshot persistence boundary');
        }
        return { status: 200, data: await storage.execute(body as WorkflowRunStorageTestkitOperation) };
      }
      throw new Error('Unexpected Workflow inventory mutation');
    });
    const runtime = createProductionDaemonWorkflowRuntime({ credentials, accountId });
    const localMethods: string[] = [];
    const localCodes: string[] = [];
    const coordinate = runtime.createCoordinatorForMachine({ machineId,
      machineAdmissionTransport: async () => { throw new Error('No Session launch before snapshot persistence'); },
      machineActionDirectTargetTransport: { machineId, invoke: async (method, params) => {
        localMethods.push(method);
        try {
          // The claim's transport adds the admission Home gave its requester.
          const result = await manager.invokeLocal(method, params, { rpcContext: { machineAdmission,
            verifyMachineAdmissionCurrent: async () => scenario !== 'wrong-home', callerAuthority: 'account_automation' } });
          if (method === RPC_METHODS.CAPABILITIES_DETECT && result && typeof result === 'object' && 'results' in result) {
            inventoryFacts = result.results as Record<string, unknown>;
          }
          if (result && typeof result === 'object' && 'errorCode' in result && typeof result.errorCode === 'string') localCodes.push(result.errorCode);
          return result;
        }
        catch (error) { const code = readRpcErrorCode(error); if (code) localCodes.push(code); throw error; }
      } } });
    try {
      const outcome = await coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'inventory-automation', causeWorkDepth: 0,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, automationCause: { kind: 'manual', invokedAt: 1 },
        definitionEnvelope: JSON.stringify({ t: 'plain', v: { workspace: { directory: root }, executionTarget: { kind: 'session' },
          inlineDefinition: { version: 1, inputs: [], defaults: { agentTarget: {
            kind: 'agent', identity: { pluginId, localId: 'agent' } } },
          blocks: [{ kind: 'step', id: 'work', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } } }),
      }).catch(error => ({ errorClass: error instanceof Error ? error.name : 'unknown',
        site: error instanceof Error ? error.stack?.split('\n').find(line => line.trimStart().startsWith('at ')) : undefined }));
      expect({ accepted, nativeAgent: inventoryFacts?.[`cli.${agent.id}`] ?? null, connections: mocks.io.mock.calls.length },
        JSON.stringify({ outcome, localMethods, localCodes, inventoryFacts }))
        .toEqual({ accepted: scenario === 'owner' || scenario === 'member',
          nativeAgent: scenario === 'owner' || scenario === 'member'
            ? expect.objectContaining({ ok: true, data: expect.objectContaining({ available: true, resolvedPath: executable }) }) : null,
          connections: 0 });
      if (scenario === 'member') {
        // O-MACH 2026-11-07 03:50 RULING: Use permits read-only detect;
        // the native capability owner still requires Manage for machine_install.
        expect(localCodes).toEqual([]);
        expect(inventoryFacts).toBeDefined();
        expect(await manager.handleRequest({ method: `${machineId}:${RPC_METHODS.CAPABILITIES_INVOKE}`,
          params: { id: 'dep.gh', method: 'install' }, callerAuthority: 'account_automation', machineAdmission }))
          .toMatchObject({ ok: false, error: { code: RPC_ERROR_CODES.FORBIDDEN } });
      } else if (scenario === 'owner') {
        // An Agent Session's own request stays refused without the proof of its Session.
        expect(await manager.handleRequest({ method: `${machineId}:${RPC_METHODS.CAPABILITIES_DETECT}`,
          params: { requests: [{ id: `cli.${agent.id}` }] }, callerAuthority: 'account_automation', machineAdmission,
          sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'turn', callerPermissionMode: 'default', requestId: 'session-action' } }))
          .toMatchObject({ errorCode: expect.any(String) });
      } else expect(localCodes.length).toBeGreaterThan(0);
    } finally { vi.unstubAllEnvs(); }
  });

  it.each([
    ['cmws3jhdt02fnwvm2fnq0zbtn', '6f8526de-3eae-469c-b61f-bfcf09721e8b', 'Rgk3nXme_ZCd7HHHxZ1YYDYXhPwm-B9HynFD2jOBhGw', 1795368715308],
    ['cmws3jrst02ftwvm25g0036ba', 'f0cb944b-257c-46c3-a55d-7160443f986f', 'U-KBRDkJPbdLDHKpIwCYiDnZYmDTDnF0V-N9dU3dmRE', 1795368701431],
  ])('admits a captured Any Archive on the trigger Machine for owned Session %s', async (sourceSessionId, sourceMachineId, occurrenceKey, occurredAt) => {
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
    onTestFinished(() => runtime.dispose());
    const accountId = 'archive-owner';
    const machineId = '6f8526de-3eae-469c-b61f-bfcf09721e8b';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const directory = tmpdir();
    const home = 'http://127.0.0.1:43187';
    releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
    const currentness = { mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null,
      contentKeyFingerprint: null, updatedAt: 1 } as const;
    const settings = AccountSettingsSchema.parse({});
    const automationId = '05e54b9e-265e-471e-bed7-0c2ccf083d41';
    const cause = AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerKind: 'sessionLifecycle', triggerId: '18b60f22-30d8-4065-a91d-04ee37eacc28',
      triggerRevision: 0, occurredAt, occurrenceKey,
      evidence: { event: 'sessionArchived', sourceSessionId, policy: { kind: 'everyMatch' } },
    });
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId,
      origin: { kind: 'automation', automationId, cause } });
    mocks.answerCurrentness.mockResolvedValue(currentness);
    mocks.fetchSessionById.mockResolvedValue({ ...createSessionRecordFixture({ id: sourceSessionId, encryptionMode: 'plain',
      active: false, archivedAt: occurredAt, metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }) }),
      ownerMetadata: { t: 'plain', v: { v: 1, workspace: { machineId: sourceMachineId, path: join(directory, 'archive-source') } } } });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: settings }, version: 1 } };
      if (path === '/v1/artifacts') return { status: 200, data: [] };
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [] } };
      throw new Error(`Unexpected Archive admission GET ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v3/automations/runs/workflow-storage') {
        return { status: 200, data: await storage.execute(body as WorkflowRunStorageTestkitOperation) };
      }
      throw new Error(`Unexpected Archive admission POST ${path}`);
    });
    const unavailable = async (): Promise<never> => { throw new Error('The Archive review does not launch a Session'); };
    const coordinate = createProductionDaemonWorkflowRuntime({ credentials, accountId }).createCoordinatorForMachine({
      machineId, machineAdmissionTransport: unavailable, machineActionDirectTargetTransport: { machineId, invoke: unavailable },
    });
    const diagnostics = vi.spyOn(logger, 'debug');
    const outcome = await coordinate({
      runId, automationId, automationCause: cause, causeWorkDepth: 0, attempt: 0, expectedRevision: 0,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        workspace: { directory }, executionTarget: { kind: 'session' },
        inlineDefinition: { version: 1, inputs: [], blocks: [{ kind: 'wait', id: 'review',
          document: { text: 'Review the archived Session', references: [], attachments: [] } }] },
      } }),
    });
    const refusal = diagnostics.mock.calls.find(([message]) => message.includes('Trigger admission refused'))?.[1];
    expect(outcome, JSON.stringify({ outcome, refusal })).toMatchObject({ state: 'waiting_for_review' });
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(storage.acceptedEnvelope()!),
    })).toMatchObject({ kind: 'available', content: {
      machineId, origin: { originSessionId: sourceSessionId }, targetSessionIds: [],
      workspaceTarget: { project: { machineId, directory } },
    } });
  });

  it('retains accepted Project access while refreshing Workflow Action policy without listing Artifact or Role inventories', async () => {
    const accountId = 'workflow-policy-owner';
    const machineId = 'workflow-policy-machine';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const home = 'http://127.0.0.1:43187';
    releaseHome = publishServerHttpRuntimeOrigin(home, 'https');
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const role = ResolvedRoleV1Schema.parse({ roleId: 'accepted-reviewer', name: 'Accepted reviewer', instructions: roleInstructionsFromTextV1('Keep the accepted instructions.'),
      engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) },
      runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { roleId: role.roleId }, blocks: [
      { kind: 'step', id: 'review', document: { text: 'Review accepted work.', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
    ] };
    // Freeze the Role through the real accepted-snapshot producer. Only the
    // external target-availability observation is supplied by this fixture.
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: tmpdir(), checkoutRootPath: tmpdir(), workspaceRefId: 'accepted-project' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      roleSelection: { settingsRoles: { [role.roleId]: role } }, admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error(`Workflow policy fixture admission failed: ${accepted.error.code}`);
    expect(accepted.snapshot.materializedLeaves[0]?.role).toMatchObject(role);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    let settingsVersion = 1;
    let settings = AccountSettingsSchema.parse({ workDepthLimit: 8, sessionAgentStartAllowListsV1: { v: 1, allowedRoleIds: [] } });
    const reads: string[] = [];
    mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    // Only authenticated Home HTTP is substituted. The installed context
    // resolver, Settings bootstrap, policy and Role readers remain real.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const target = new URL(String(url));
      expect(target.origin).toBe(home);
      reads.push(target.pathname);
      if (target.pathname === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (target.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (target.pathname === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: settings }, version: settingsVersion } };
      if (target.pathname === '/v1/artifacts') return { status: 200, data: [] };
      if (target.pathname === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [{ key: 'role-overrides', revision: 1,
        content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } }] } };
      throw new Error(`Unexpected Workflow policy HTTP read ${target.pathname}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      if (new URL(String(url)).pathname === '/v3/automations/runs/workflow-storage') {
        return { status: 200, data: await storage.execute(body as WorkflowRunStorageTestkitOperation) };
      }
      throw new Error('Unexpected Workflow policy HTTP mutation');
    });
    const snapshot = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false });
    if (!snapshot.scopeKey) throw new Error('Missing Workflow policy Account scope');
    const catalog = await loadPromptLibraryCatalogV1({ mode: 'plain', material: null, readRows: async () =>
      PromptLibraryRowsListResponseV1Schema.parse((await axios.get(`${home}${PROMPT_LIBRARY_ROWS_ROUTE_V1}`)).data) });
    expect(commitActivePromptLibraryCatalog({ scopeKey: snapshot.scopeKey,
      lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), catalog })).toBe(true);
    reads.length = 0;
    const unavailable = async (): Promise<never> => { throw new Error('Refused work must not reach a Machine'); };
    const resolveContext = createWorkflowActionContextResolver(createCredentialedWorkflowMaterializationHostV1({
      credentials, accountId, serverId: configuration.activeServerId,
      callMachineAction: unavailable, readWorkflowDefinition: unavailable,
    }));
    const runOwner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId,
      storage: createWorkflowRunStorageClient({ token: credentials.token, serverHttpBaseUrl: home }),
      definitions: { get: unavailable },
      resolveEncryption: async signal => {
        const encryption = await resolveAutomationWorkerAccountEncryption({ token: credentials.token, credentials, signal });
        if (encryption.kind !== 'available') throw new Error('Workflow fixture Account encryption unavailable');
        return encryption;
      },
    });
    const acceptedContext = await resolveContext({ runId, authorization: accepted.snapshot.authorization,
      workspace: accepted.snapshot.workspaceTarget.project, workDepth: accepted.snapshot.workDepth, role });
    await expect(runOwner.execute({ actionId: 'workflow.run.get', input: { runId, includeUsage: false },
      context: acceptedContext })).resolves.toMatchObject({ run: { id: runId } });
    const leaf = (await readWorkflowAcceptedAgentStartLeavesV1(accepted.snapshot))[0]!;
    const admitNewAction = async (minSettingsVersion?: number) => {
      const context = await resolveContext({ runId, authorization: accepted.snapshot.authorization,
        workspace: accepted.snapshot.workspaceTarget.project, workDepth: accepted.snapshot.workDepth, role,
        ...(minSettingsVersion === undefined ? {} : { minSettingsVersion }) });
      return admitActionAgentStartV1(context, readWorkflowRunLeafStartRequestV1(leaf), context.agentStartContext ?? null);
    };
    expect(await admitNewAction()).toMatchObject({ ok: false, error: { errorCode: 'policy_denied_field' } });
    const firstSettingsReads = reads.filter(path => path === '/v2/account/settings').length;
    expect(firstSettingsReads).toBe(0);
    settingsVersion++;
    settings = AccountSettingsSchema.parse({ workDepthLimit: 0, sessionAgentStartAllowListsV1: { v: 1, allowedRoleIds: null } });
    expect(await admitNewAction(settingsVersion)).toMatchObject({ ok: false, error: { errorCode: 'work_depth_exceeded' } });
    expect(reads.filter(path => path === '/v2/account/settings').length).toBe(1);
    expect(storage.acceptedEnvelope()).toBe(acceptedEnvelope);
    expect(reads.filter(path => path === '/v1/artifacts' || path === PROMPT_LIBRARY_ROWS_ROUTE_V1),
      'already-accepted work needs fresh policy, not full source inventories').toEqual([]);
  });
});

describe('production daemon Workflow plugin approval composition', () => {
  afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

  it.each([
    { requester: 'person' }, { requester: 'person-without-session' }, { requester: 'missing' },
    { requester: 'wrong' }, { requester: 'admitted' },
    { requester: 'person', originReadFailure: 502 }, { requester: 'person', originReadFailure: 503 },
    { requester: 'person', originReadFailure: 504 }, { requester: 'person', originReadFailure: 'ECONNRESET' },
    { requester: 'person', originReadFailure: 401 }, { requester: 'person', originReadFailure: 403 },
    { requester: 'person', originReadFailure: 404 },
  ] as const)('binds the starter for an Agent-only plugin leaf across approval and coordinator reconstruction ($requester, $originReadFailure)', async scenario => {
    const { requester } = scenario;
    let originReadFailure = 'originReadFailure' in scenario ? scenario.originReadFailure : undefined;
    const originSessionUnavailable = originReadFailure === 401 || originReadFailure === 403 || originReadFailure === 404;
    const originSessionId = 'c111111111111111111111111';
    const { fetchSessionById } = await vi.importActual<typeof import('@/session/transport/http/sessionsHttp')>('@/session/transport/http/sessionsHttp');
    mocks.fetchSessionById.mockImplementation(fetchSessionById);
    const accountId = 'workflow-plugin-owner';
    const machineId = 'workflow-plugin-machine';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const pluginId = 'acme.workflow-approval';
    const localId = 'update';
    const actionId = `${pluginId}/actions/${localId}`;
    // The full token still asks. For the admitted-effect case the person
    // explicitly named both the Workflow start and the contributed Action.
    const grant = requester === 'admitted' ? { ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: ['workflow.run.start', actionId] } } : API_TOKEN_FULL_GRANT_V1;
    const credentialId = '8f250f0e-4f31-4f7d-8f68-61638b73b526';
    const installationKeys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(23));
    let originalPrincipalRevoked = requester === 'admitted';
    let authorityReads = 0;
    const home = configuration.apiServerUrl;
    const serverId = configuration.activeServerId;
    const hasOriginSession = requester !== 'person-without-session';
    const starter = { requestRef: 'authenticated-person-start',
      requester: { serverId: hasOriginSession ? serverId : 'srv_workflow_plugin',
        accountId: requester === 'wrong' ? 'another-person' : accountId } };
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
    const inputSchema = { type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'], additionalProperties: false };
    const outputSchema = { type: 'object', properties: { changed: { type: 'boolean' } }, required: ['changed'], additionalProperties: false };
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
        serverUrl: home, resolveCurrentMachineId: () => machineId }) }, plugins: [{
      manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { actions: [{ id: localId, title: 'Update',
        dangerLevel: 'writesRemote', scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' }, inputSchema, resultSchema: outputSchema,
        confirmation: { title: 'Apply update' } }] } }),
      files: { 'daemon.mjs': 'let calls = 0; export function readCalls() { return calls; } export function activate(api) { api.actions.register("update", async () => { calls++; return { changed: true }; }); }' },
    }] });
    let observation = new AbortController();
    let coordinating: Promise<unknown> | undefined;
    const drainObservation = async () => {
      observation.abort();
      await coordinating?.catch(() => undefined);
    };
    onTestFinished(drainObservation);
    try {
      const readCalls = fixture.modulesByPluginId.get(pluginId)?.readCalls;
      if (typeof readCalls !== 'function') throw new Error('Missing physical plugin effect observation');
      const settings = AccountSettingsSchema.parse({});
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: 'srv_workflow_plugin' } } })), { status: 200 }));
      const originSession = V2SessionByIdResponseSchema.parse({ session: createSessionRecordFixture({
        id: originSessionId, encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: tmpdir() }),
      }) });
      let originReads = 0;
      let sessionListReads = 0;
      let approvalCreates = 0;
      const artifacts = new Map<string, { id: string } & Record<string, unknown>>();
      const blocks = [{ kind: 'action' as const, id: 'update', actionId, input: { enabled: { kind: 'literal' as const, value: false } } },
        ...(requester === 'admitted' ? [{ kind: 'action' as const, id: 'update-again', actionId,
          input: { enabled: { kind: 'literal' as const, value: true } } }] : [])];
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks };
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: { startedBy: 'user', definition,
          authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, inputs: {}, machineId,
          materializedLeaves: blocks.map(block => ({ sourceKey: '$root', blockId: block.id, kind: 'action' as const, actionId, selection: {},
            executionTarget: { kind: 'session' as const }, authoredWorkspace: { kind: 'inherit' as const }, actionInput: {}, actionContract: { inputSchema, outputSchema } })),
          source: { kind: 'inline' }, executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId, directory: tmpdir(), checkoutRootPath: tmpdir() } },
          origin: { kind: 'direct', ...(hasOriginSession ? { originSessionId: originSessionId } : {}),
            ...(requester === 'missing' ? {} : { authenticatedStarterV1: starter }) },
          authorization: { ...(requester === 'person' || requester === 'admitted' ? {
            externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'accepted-workflow-root', binding: {
              serverIdentityId: 'srv_workflow_plugin', accountId, principalId: accountId, credentialId, grant, patSurface: 'api',
              custodianAccountId: accountId, machineId, installationId: 'workflow-installation', actionId: 'workflow.run.start',
              requestId: starter.requestRef, requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
              admittedMachineRole: 'manage',
            } }),
          } : {}), principal: requester === 'person' || requester === 'admitted'
            ? { kind: 'api', accountId, principalId: accountId, credentialId }
            : { kind: 'host' }, admittedPermissionCeiling: 'default' } } }));
      const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
      // Only HTTP/Socket.IO persistence and transport are replaced. Production
      // Workflow composition, plugin loading, policy, approvals and codecs run.
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v2/sessions') sessionListReads++;
        if (path === `/v2/sessions/${originSessionId}`) {
          originReads++;
          if (originReadFailure === 'ECONNRESET') throw Object.assign(new Error('Connection reset'), { code: originReadFailure });
          if (originReadFailure === 401) return { status: 401, data: { error: 'not_authenticated' } };
          if (originReadFailure === 403) return { status: 403, data: { error: 'session_access_denied' } };
          if (originReadFailure === 404) return { status: 404, data: { error: 'Session not found' } };
          if (originReadFailure !== undefined) return { status: originReadFailure, data: 'Home unavailable' };
          return { status: 200, data: originSession };
        }
        if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: settings }, version: 1 } };
        if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), [...artifacts.values()]) };
        if (path.startsWith('/v1/artifacts/')) {
          const artifact = artifacts.get(path.split('/').at(-1)!);
          // The approval owner checks its exact deterministic id before creation.
          // Match Home's absent-row response rather than a malformed HTTP 200.
          return artifact ? { status: 200, data: artifact } : { status: 404, data: { error: 'Artifact not found' } };
        }
        if (path === `/v1/machines/${machineId}/access`) return { status: 200,
          data: createMachineAccessReadFixture({ machineId, custodianAccountId: accountId, role: 'manage', effectiveAccessClass: 'full' }) };
        if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [{ key: 'role-overrides', revision: 1,
          content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } }] } };
        throw new Error(`Unexpected Workflow HTTP read ${path}`);
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v3/automations/runs/workflow-storage') return { status: 200, data: await storage.execute(body as WorkflowRunStorageTestkitOperation) };
        if (path === '/v1/artifacts/read') return artifactReadResponse(body, id => artifacts.get(id) ?? null);
        if (!body || typeof body !== 'object') throw new Error('Invalid Artifact request');
        if (path === '/v1/artifacts' && 'id' in body && typeof body.id === 'string') {
          approvalCreates++;
          artifacts.set(body.id, { ...body, id: body.id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
          return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
        }
        if (path.startsWith('/v1/artifacts/')) {
          const id = path.split('/').at(-1)!;
          const existing = artifacts.get(id);
          if (!existing) throw new Error('Missing Artifact');
          const request = body as Record<string, unknown>;
          if (request.expectedHeaderVersion !== undefined && request.expectedHeaderVersion !== existing.headerVersion
            || request.expectedBodyVersion !== undefined && request.expectedBodyVersion !== existing.bodyVersion) {
            return { status: 200, data: { success: false, error: 'version-mismatch' } };
          }
          const headerVersion = Number(existing.headerVersion) + (request.header === undefined ? 0 : 1);
          const bodyVersion = Number(existing.bodyVersion) + (request.body === undefined ? 0 : 1);
          artifacts.set(id, { ...existing, ...(request.header === undefined ? {} : { header: request.header }),
            ...(request.body === undefined ? {} : { body: request.body }), headerVersion, bodyVersion });
          return { status: 200, data: { success: true, headerVersion, bodyVersion } };
        }
        throw new Error(`Unexpected Workflow HTTP mutation ${path}`);
      });
      vi.spyOn(axios, 'request').mockImplementation(async request => {
        const path = new URL(String(request.url)).pathname;
        if (request.method === 'POST' && path === ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1) {
          authorityReads++;
          return { status: 200, data: { tokens: originalPrincipalRevoked ? [] : [{ tokenId: credentialId,
            label: { content: { t: 'plain', v: 'Workflow starter' }, recipientEnvelope: null }, displayPrefix: 'hap_v1_8f250f0e', createdAt: new Date(1).toISOString(), lastUsedAt: null,
            expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false, grant,
            parentTokenId: null, activeChildCount: 0, embedConfig: null }] } };
        }
        throw new Error(`Unexpected Workflow HTTP request ${path}`);
      });
      mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      bindApiSessionSocketMock(mocks.io, createApiSessionSocketStub());
      const snapshot = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false });
      if (!snapshot.scopeKey) throw new Error('Missing Workflow Account scope');
      const catalog = await loadPromptLibraryCatalogV1({ mode: 'plain', material: null, readRows: async () =>
        PromptLibraryRowsListResponseV1Schema.parse((await axios.get(`${home}${PROMPT_LIBRARY_ROWS_ROUTE_V1}`)).data) });
      expect(commitActivePromptLibraryCatalog({ scopeKey: snapshot.scopeKey,
        lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), catalog })).toBe(true);
      const unavailable = async (): Promise<never> => { throw new Error('Unexpected machine transport'); };
      const runtime = createProductionDaemonWorkflowRuntime({ credentials, accountId, serverId });
      const coordinate = () => runtime.createCoordinatorForMachine({
        machineId, machineAdmissionTransport: unavailable, machineActionDirectTargetTransport: { machineId, invoke: unavailable },
        serverIdentityId: 'srv_workflow_plugin',
        installationIdentity: { installationId: 'workflow-installation', privateKey: installationKeys.secretKey } });
      let attempt = 0;
      const currentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
      const claim = () => ({ runId, attempt, expectedRevision: storage.run().revision, acceptedEnvelope,
        accountCurrentness: currentness });
      const activeLeaves = () => storage.rows().filter(row => row.index.parentRecordId !== null
        && row.index.attempt === String(attempt));
      let initial = coordinate()({ ...claim(), signal: observation.signal });
      coordinating = initial;
      void initial.catch(() => undefined);
      if (originReadFailure !== undefined && !originSessionUnavailable) {
        expect(await initial).toMatchObject({ state: 'interrupted', reason: 'server_unreachable' });
        expect(approvalCreates).toBe(0);
        expect(artifacts.size).toBe(0);
        expect(readCalls()).toBe(0);
        expect(originReads).toBe(1);
        expect(sessionListReads).toBe(0);

        // The automation worker persists the coordinator's parent Run outcome.
        await storage.execute({ operation: 'transition', runId, parentAttempt: attempt,
          expectedRevision: storage.run().revision, state: 'interrupted', checkpointEnvelope: storage.checkpointEnvelope()! });
        const invocation = activeLeaves()[0];
        if (!invocation) throw new Error('Missing interrupted invocation');
        const owner = createWorkflowRunActionOwner({
          resolveAccountId: async () => accountId,
          storage: createWorkflowRunStorageClient({ token: credentials.token, serverHttpBaseUrl: home }),
          definitions: { get: unavailable },
          resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
          isAcceptedAuthorizationCurrent: runtime.isAcceptedAuthorizationCurrent,
          observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({
            runId, credentials, machineId, progress, getRun: unavailable,
          }),
        });
        const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default' } as const;
        const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
          actionId: 'workflow.run.invocations.get', input: { runId, invocationId: invocation.index.id }, context,
        }));
        const retry = details.invocation.recoveryAvailability?.retry;
        if (retry?.kind !== 'available') throw new Error(`The interrupted invocation must offer Try again: ${JSON.stringify(retry)}`);
        originReadFailure = undefined;
        await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: {
          runId, expectedRevision: storage.run().revision, invocation: { recordId: invocation.index.id },
          causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' },
        } })).resolves.toMatchObject({ disposition: 'accepted', run: { state: 'queued' } });
        expect(authorityReads).toBe(1);
        authorityReads = 0;
        attempt = 1;
        await storage.execute({ operation: 'transition', runId, parentAttempt: attempt,
          expectedRevision: storage.run().revision, state: 'claimed', checkpointEnvelope: storage.checkpointEnvelope()! });
        initial = coordinate()({ ...claim(), signal: observation.signal });
        coordinating = initial;
        void initial.catch(() => undefined);
      }
      if (requester === 'admitted') {
        const admitted = await initial;
        expect(admitted, JSON.stringify(admitted)).toMatchObject({ state: 'succeeded' });
        expect(authorityReads).toBe(0);
        expect(readCalls()).toBe(2);
        expect(artifacts.size).toBe(0);
        return;
      }
      if (requester === 'missing' || requester === 'wrong') {
        expect(await initial).toMatchObject({ state: 'interrupted', reason: 'approval_requester_unavailable' });
        expect(authorityReads).toBe(0);
        const failedLeaves = storage.rows().filter(row => row.index.parentRecordId !== null);
        expect(failedLeaves).toMatchObject([{ index: { lifecycle: 'failed' } }]);
        expect(failedLeaves.map(row => openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
            sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
            memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
          envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) })))
          .toMatchObject([{ kind: 'available', content: { invocationPath: { blockId: 'update' }, reason: { code: 'approval_requester_unavailable' } } }]);
        expect(artifacts.size).toBe(0);
        expect(readCalls()).toBe(0);
        return;
      }
      await vi.waitFor(() => {
        expect(activeLeaves())
          .toMatchObject([{ index: { lifecycle: 'waiting_for_approval' } }]);
        expect(artifacts.size).toBe(1);
      });
      if (originSessionUnavailable) {
        expect(originReads).toBe(1);
        expect(sessionListReads).toBe(0);
        expect(approvalCreates).toBe(1);
      }
      expect(authorityReads).toBe(0);
      expect(readCalls()).toBe(0);
      // Losing this claim interrupts observation, not the admitted Action or its
      // durable approval. Reconstruct from that retained state after the decision.
      observation.abort();
      await expect(initial).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      expect(activeLeaves())
        .toMatchObject([{ index: { lifecycle: 'waiting_for_approval' } }]);
      const artifactId = [...artifacts.keys()][0]!;
      const store = createCliApprovalsArtifactStore({ credentials });
      const approval = await store.targetActionApprovalsGet({ artifactId });
      expect(approval).toMatchObject({ requestedSurface: 'agent', qualifiedActionId: actionId, status: 'open',
        replayPlacement: { serverId, machineId }, executionOriginV1: { serverId, serverIdentityId: 'srv_workflow_plugin', machineId,
          caller: { kind: 'workflowRun', runId, authenticatedStarterV1: starter },
          ...(hasOriginSession ? { actionRequestAttributionV1: { ...starter,
            persona: { serverId, sessionId: originSessionId }, origin: null } } : {}) } });
      if (!hasOriginSession) expect(approval?.executionOriginV1).not.toHaveProperty('actionRequestAttributionV1');
      expect(artifacts.size).toBe(1);
      expect(readCalls()).toBe(0);
      const startupHome = await createTempDir('workflow-approval-startup-');
      const replayDiagnostics = vi.spyOn(logger, 'debug');
      const daemon = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: startupHome,
        activeServerDir: join(startupHome, 'servers', serverId), serverId, serverHttpBaseUrl: home,
        machineId, custodianAccountId: accountId,
        credentials: { ...credentials, credentialProvenance: 'stored_session' },
        connectedServicesMaterializationBaseDir: join(startupHome, 'connected-services'), registry: new ConnectedServiceRuntimeRegistry(),
        trackedSessions: new Map(), getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
        beforeStartup: async () => {
          await writeStoredCredentialsForServerId(serverId, credentials);
          // Reconstruct the same installed daemon that signed the leaf input.
          await writeFile(configuration.installationIdentityFile, JSON.stringify({ version: 1,
            installationId: 'workflow-installation', createdAt: 1,
            publicKey: Buffer.from(installationKeys.publicKey).toString('base64url'),
            privateKey: Buffer.from(installationKeys.secretKey).toString('base64url'),
          }), { mode: 0o600 });
          // Claiming the Run kept its requester's sign-in on this computer.
          const custody = await retainWorkflowRequesterCredentials({ scopeId: runId, credentials, fromRunClaim: true,
            attribution: { serverId, accountId, machineId, installationId: 'workflow-installation' },
            happyHomeDir: configuration.happyHomeDir, homeServerIdentityId: 'srv_workflow_plugin',
            machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, role: 'manage', encryptionMode: 'plain' } });
          onTestFinished(() => custody.cleanup());
        },
        startup: { resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: 'srv_workflow_plugin' }),
          workflowAcceptedAuthorizationCurrentness: runtime.isAcceptedAuthorizationCurrent } });
      try {
        const ingress = daemon.runtime.externalActionIngressOwner;
        if (!ingress) throw new Error('Missing production daemon approval ingress');
        // The authenticated Machine RPC receiver stamps this authority; UI
        // surface text alone must not elevate the daemon's terminal credential.
        const replay = (input: { artifactId: string; decision: 'approve' }) => ingress.executor.execute('approval.request.decide',
          { ...input, serverIdentityId: 'srv_workflow_plugin', originServerId: serverId },
          { surface: 'rpc', authority: 'present_user', serverId, serverIdentityId: 'srv_workflow_plugin', runtimeAccountId: accountId,
            actionCaller: { kind: 'host' } });
        const decided = await replay({ artifactId, decision: 'approve' });
        expect(decided, JSON.stringify({ decided, effects: readCalls(),
          stale: replayDiagnostics.mock.calls.find(([message]) => message === '[RPC] Contributed approval origin is stale')?.[1] }))
          .toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(readCalls()).toBe(1);
        expect(await replay({ artifactId, decision: 'approve' })).toMatchObject({ ok: true, result: { status: 'executed' } });
        // The effect has already executed through its own approval ingress.
        // Revoking its original Run principal must not hide that durable result
        // or authorize another plugin invocation during observation/reclaim.
        originalPrincipalRevoked = true;
        authorityReads = 0;
        observation = new AbortController();
        const resumed = coordinate()({ ...claim(), signal: observation.signal });
        coordinating = resumed;
        const reclaimed = await resumed;
        expect(reclaimed, JSON.stringify({ reclaimed, authorityReads, effects: readCalls() })).toMatchObject({ state: 'succeeded' });
        expect(authorityReads).toBe(0);
        expect(readCalls()).toBe(1);
        expect(approvalCreates).toBe(1);
        expect(artifacts.size).toBe(1);
        if (originSessionUnavailable) {
          expect(originReads).toBe(1);
          expect(sessionListReads).toBe(0);
        }
        expect(activeLeaves()).toMatchObject([{ index: { lifecycle: 'completed' } }]);
      } finally { await daemon.dispose(); await removeTempDir(startupHome); }
    } finally {
      await drainObservation();
      await fixture.dispose();
    }
  });
});

describe('workflow actual Session reuse metadata', () => {
  const sessionId = 'c123456789012345678901234';
  const credentials = { token: 'token', encryption: null } as const;
  const session = {
    id: sessionId, active: true, activeAt: 1, createdAt: 1, updatedAt: 1,
    encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
    ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/owner/checkout', machineId: 'machine-1' } } },
  };

  beforeEach(() => {
    mocks.fetchSessionById.mockResolvedValue(session);
    mocks.lookupSessionsByTags.mockImplementation(async ({ tags }) => ({ state: 'available', tags, sessions: [] }));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ version: 1, settingsVersion: 1 }) };
      }
      if (path === '/v2/sessions' || path === '/v2/sessions/archived') return { status: 200,
        data: { sessions: [], nextCursor: null, hasNext: false } };
      throw new Error(`Unexpected Session lookup read: ${path}`);
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('uses the authorized owner cwd and rejects another Machine before preparation', async () => {
    await expect(resolveWorkflowSessionConversation({ credentials, sessionId, machineId: 'machine-1' }))
      .resolves.toMatchObject({ sessionId, machineId: 'machine-1', directory: '/owner/checkout' });
    const refused: unknown[] = [];
    await expect(resolveWorkflowSessionConversation({ credentials, sessionId, machineId: 'machine-2',
      onUnavailable: (details) => { refused.push(details); } })).resolves.toBeNull();
    expect(refused).toMatchObject([{ reason: 'machine_mismatch', expected: { ids: ['machine-2'] }, observed: { ids: ['machine-1'] } }]);
  });

  it.each(['remote', "a colleague's computer", "a colleague's computer with full access", "a colleague's computer with full access that refuses", 'remote-lent', 'remote-lent-source-refused', 'wrong-machine', 'missing-machine'] as const)
  ('executes a selected Session through production daemon composition using its own verified Machine (%s)', async scenario => {
    const accountId = 'account-1';
    const reachable = scenario !== 'wrong-machine' && scenario !== 'missing-machine';
    const refused = scenario === "a colleague's computer with full access that refuses";
    const machineId = 'coordinator-machine';
    const sourceRefused = scenario === 'remote-lent-source-refused';
    const needsRequesterContext = scenario === 'remote-lent' || sourceRefused;
    const accountCredentials = (sub: string) => ({
      token: `fixture.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`, encryption: null,
    });
    const scopedCredentials = needsRequesterContext ? accountCredentials(accountId) : credentials;
    const sourceContext = 'Context from the requester attachment source';
    if (needsRequesterContext) {
      // Install an executable attachment fixture. Its callback is the
      // external source boundary; the coordinator, owner and sender are real.
      const attachment = definePlugin({
        id: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1.pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
        composer: { attachments: { [TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1.localId]: {
          title: 'Entry', icon: 'error', cardinality: 'many', value: defineProtocolObject({}, { policy: 'closed' }),
          runtime: {
            async resolveForDispatch({ attachments }) {
              return { attachments: attachments.map(({ instanceId }) => ({
                instanceId, status: 'ready' as const, context: sourceContext,
              })) };
            },
          },
        } } },
      });
      const runtimeFixture = await createAuthoredAdmittedPluginRuntimeFixture({
        controller: pluginReloadController,
        plugins: [{ manifest: attachment.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
          instantiateCommittedModule: () => ({ activate: attachment.activate }) }],
        async resolveContributes(happyHomeDir) {
          return createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'first_party',
          }));
        },
        runtimeOptions: { scopedActionRuntime: {
          credentials: sourceRefused ? accountCredentials('other-account') : scopedCredentials,
          actionsSettingsProvider: createActionSettingsProvider(),
        } },
      });
      onTestFinished(() => runtimeFixture.dispose());
    }
    const participantMachineId = 'participant-machine';
    const directory = '/participant-only/checkout';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const releaseHome = publishServerHttpRuntimeOrigin('http://127.0.0.1:43187', 'https');
    const localId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: 'unused' });
    let admittedLocalId = localId;
    const remoteSession = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true,
      metadata: JSON.stringify({ path: directory, ...(scenario === 'missing-machine' ? {} : {
        machineId: scenario === 'wrong-machine' ? machineId : participantMachineId,
      }), runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} },
      ...(reachable ? { sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
        identity: { callerCreationNamespace: 'workflow-participant-test', creationKey: sessionId },
        recipe: { execution: { machineId: participantMachineId, directory: { kind: 'path', path: directory } },
          organization: { folderId: null, tagIds: [] },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
      }) } : {}),
    }) });
    mocks.fetchSessionById.mockResolvedValue(remoteSession);
    // Session readiness reaches the actual target's process adapter, even
    // when the existing Session is already active. No new Session is created.
    const replacementAwareRpc = vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(
      new Error('An admitted Workflow participant cannot follow a Machine replacement'));
    const exactMachineRpc = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
      expect(request.machineId).toBe(participantMachineId);
      expect(request.requireCurrentMachine).toBe(true);
      if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION && refused) return { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'This computer starts no Sessions now.' };
      if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION) return { type: 'success', sessionId };
      if (request.method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE) return { status: 'success', sessionId };
      throw new Error(`Unexpected remote Session process request: ${request.method}`);
    });
    const conversation = { kind: 'existing_session' as const, sessionId, machineId: participantMachineId };
    const attachments = needsRequesterContext ? [{
      v: 1 as const, instanceId: 'attached-task', attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1, key: 'task',
      value: {
        v: 1, entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task') },
        sourceInstance: { source: INTERNAL_TASK_SOURCE_V1, sourceInstanceId: '00000000-0000-4000-8000-000000000001' },
      },
      presentation: { label: 'Task before dispatch', typeLabel: 'Task' },
    }] : [];
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'opinion',
      execution: { conversation }, document: { text: 'Give your opinion', references: [], attachments }, input: [], result: { kind: 'text' } }] };
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
        startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, inputs: {}, machineId,
        source: { kind: 'inline' }, executionTarget: { kind: 'session' }, origin: { kind: 'direct' },
        workspaceTarget: { project: { machineId, directory: tmpdir(), checkoutRootPath: tmpdir() } },
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
        materializedLeaves: [{ sourceKey: '$root', blockId: 'opinion', kind: 'step', selection: { conversation },
          executionTarget: { kind: 'session' }, authoredWorkspace: { kind: 'inherit' } }],
      } }));
    const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    type AdmissionRequest = Parameters<NonNullable<Parameters<typeof import('@/session/services/sendSessionMessage').sendSessionMessage>[0]['machineAdmissionTransport']>>[0];
    const admissions: AdmissionRequest[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      if (!String(url).endsWith('/v3/automations/runs/workflow-storage')) throw new Error(`Unexpected HTTP write: ${new URL(String(url)).pathname}`);
      return { status: 200, data: await storage.execute(body as WorkflowRunStorageTestkitOperation) };
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ version: 1, settingsVersion: 1 }) };
      }
      if (needsRequesterContext && path === `/v1/machines/${participantMachineId}`) return { status: 200, data: {
        machine: MachinePublishedRowV1Schema.parse({
          id: participantMachineId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
          managedMachineRef: null, metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
          storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          access: { custodian: { accountId: 'colleague', displayName: 'Colleague' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
        }),
      } };
      if (path === `/v1/machines/${participantMachineId}`) return { status: 200, data: { machine: { id: participantMachineId, kind: 'persistent', storageMode: 'plain', active: true, revokedAt: null, replacedByMachineId: null,
        ...(scenario === 'remote' ? {} : { access: { custodian: { accountId: 'colleague', displayName: 'Colleague' }, role: 'use', resourceMode: 'plain', accessState: 'ready',
          ...(scenario === "a colleague's computer" && config?.headers?.[MACHINE_ACCESS_CLASS_HTTP_HEADER_V1] && config.headers.Accept === MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 ? { sessionStart: 'scoped' } : {}) } }) } } };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: remoteSession } };
      if (path === `/v2/sessions/${sessionId}/messages/reply-capability`) return {
        status: 200, data: SessionMessageReplyCapabilityV1Schema.parse({ v: 1, protocolVersions: [1] }),
      };
      if (path === `/v2/sessions/${sessionId}/messages/by-local-id/${encodeURIComponent(admittedLocalId)}/reply`) return {
        status: 200, data: SessionMessageReplyReadResultV1Schema.parse({ v: 1, status: 'available',
          progress: { v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: 'participant-turn',
            outcome: { kind: 'answer', result: { sessionId, messageId: 'answer' } } } }),
      };
      if (path.includes('/messages/by-local-id/')) return { status: 200, data: { message: {
        id: 'question', seq: 1, localId: admittedLocalId, createdAt: 1, updatedAt: 1,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Give your opinion' } } },
      } } };
      if (path.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 3,
        turns: [{ turnId: 'participant-turn', status: 'completed', startedAt: 1, updatedAt: 3,
          transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1,
            endSeqInclusive: 2, finalAssistantMessageSeq: 2 } }] } };
      if (path.endsWith('/messages')) return { status: 200, data: { hasMore: false, messages: [{ id: 'answer', seq: 2,
        localId: null, createdAt: 2, updatedAt: 2, content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Remote opinion' } } } }] } };
      if (path.endsWith('/pending')) return { status: 200, data: { pending: [], version: 0 } };
      throw new Error(`Unexpected HTTP read: ${path}`);
    });
    const runtime = createProductionDaemonWorkflowRuntime({ credentials: scopedCredentials, accountId, machineOwnRuntime: true });
    const unavailable = async (): Promise<never> => { throw new Error('No fresh Session or coordinator native effect is authorized'); };
    const coordinate = runtime.createCoordinatorForMachine({ machineId,
      machineActionDirectTargetTransport: { machineId, invoke: unavailable },
      machineAdmissionTransport: async request => {
        admissions.push(request);
        admittedLocalId = request.localId;
        return { status: 'accepted', localId: request.localId };
      } });
    try {
      const outcome = await coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
      const progress = storage.rows().map(row => openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
          sequence: row.index.sequence, parentRecordId: row.index.parentRecordId, memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
        envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) }));
      if (sourceRefused) {
        expect(admissions).toEqual([]);
        expect(progress).toContainEqual(expect.objectContaining({ kind: 'available', content: expect.objectContaining({
          reason: { code: 'attachment_unavailable', failureCause: expect.objectContaining({ errorCode: 'plugin_action_caller_unavailable' }) },
        }) }));
      } else if (refused) {
        // The step ends before anything is sent: no message waits there and starts the Session later.
        expect(outcome.state).not.toBe('succeeded');
        expect(progress).toContainEqual(expect.objectContaining({ content: expect.objectContaining({ blockKind: 'step', reason: { code: 'SPAWN_FAILED' } }) }));
        expect(admissions).toEqual([]);
      } else if (reachable) {
        expect(outcome, JSON.stringify(progress)).toMatchObject({ state: 'succeeded' });
        // A colleague's computer that starts it without the person's sign-in does so for the message, which the Home admits.
        if (scenario === "a colleague's computer") expect(exactMachineRpc).not.toHaveBeenCalled();
        else expect(exactMachineRpc).toHaveBeenCalled();
        expect(replacementAwareRpc).not.toHaveBeenCalled();
        expect(admissions).toMatchObject([{ sessionId, targetMachineId: participantMachineId, reply: { mode: 'wait' } }]);
        if (needsRequesterContext) {
          const content = admissions[0]?.content;
          if (content?.t !== 'plain' || !content.v || typeof content.v !== 'object' || !('meta' in content.v)) {
            throw new Error('Expected the Workflow to offer a plain Session input with metadata');
          }
          expect(readHappierStructuredInputV1FromMeta(content.v.meta)?.composerAttachments).toMatchObject([{
            attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1, presentation: { dispatchContext: sourceContext },
          }]);
        }
        expect(progress).toContainEqual(expect.objectContaining({ kind: 'available', content: expect.objectContaining({
          blockKind: 'step', result: 'Remote opinion', execution: expect.objectContaining({ kind: 'session', sessionId }),
          workspace: { descriptor: { machineId: participantMachineId, directory, checkoutRootPath: directory } },
        }) }));
      } else {
        expect(admissions).toEqual([]);
        expect(exactMachineRpc).not.toHaveBeenCalled();
        expect(replacementAwareRpc).not.toHaveBeenCalled();
        expect(outcome).toMatchObject({ state: 'interrupted', reason: 'workflow_conversation_unavailable' });
        expect(progress).toContainEqual(expect.objectContaining({ kind: 'available', content: expect.objectContaining({
          reason: { code: 'workflow_conversation_unavailable', details: expect.objectContaining({
            reason: 'machine_mismatch', expected: { kind: 'string', ids: [participantMachineId] },
          }) },
        }) }));
      }
    } finally { releaseHome(); }
  });

  it.each([true, false])('retains a remote Session for same-conversation recovery only with its recorded Machine (witness=%s)', async witness => {
    const machineId = 'participant-machine';
    const workspace = { machineId, directory: '/participant-only/checkout', checkoutRootPath: '/participant-only/checkout' };
    mocks.fetchSessionById.mockResolvedValue(createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true,
      metadata: JSON.stringify({ machineId, path: workspace.directory }) }));
    const unused = async (): Promise<never> => { throw new Error('Recovery may only read the exact retained Session'); };
    const owner = createProductionWorkflowConversationOwner({ credentials, machineId: 'coordinator-machine',
      createFreshConversation: unused, resolveSharedRunConversation: unused, resolveProducerConversation: unused,
      resolveExistingSessionConversation: input => resolveWorkflowSessionConversation({ ...input, credentials }) });
    const request: Parameters<typeof owner.prepare>[0] = { runId: 'run-1',
      step: { kind: 'step', id: 'opinion', document: { text: 'Continue', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
      invocation: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'opinion', scope: [] },
        logicalInvocationRecordId: 'current', attempt: '1', recovery: { conversation: 'same_conversation', input: { kind: 'original' } } },
      recoveryPreviousExecution: { kind: 'session', sessionId, localInputId: 'original-input' },
      ...(witness ? { recoveryPreviousWorkspace: workspace } : {}),
      execution: { conversation: { kind: 'fresh' } }, executionTarget: { kind: 'session' },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } };
    if (witness) await expect(owner.prepare(request)).resolves.toMatchObject({ existing: { sessionId, machineId, directory: workspace.directory } });
    else await expect(owner.prepare(request)).rejects.toMatchObject({ code: 'workflow_conversation_unavailable', details: { reason: 'machine_mismatch' } });
  });

  it('projects timestamped controls from authenticated Session owner metadata', async () => {
    const ref = { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'saved-model' };
    mocks.fetchSessionById.mockResolvedValue({ ...session, ownerMetadata: { t: 'plain', v: { v: 1,
      workspace: { path: '/owner/checkout', machineId: 'machine-1' },
      nativeSession: { runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } },
      runtime: { permissionMode: 'read-only', permissionModeUpdatedAt: 200,
        allowedTools: ['mcp__wilson-brief__*'], unlistedTools: 'deny',
        modelSelectionIntentV1: { v: 1, selection: ref, updatedAt: 200 } },
    } } });
    expect(await resolveWorkflowSessionConversation({ credentials, sessionId, machineId: 'machine-1' }))
      .toMatchObject({ runtimeSelection: { allowedTools: ['mcp__wilson-brief__*'], unlistedTools: 'deny' }, runtimeSnapshot: {
        permissionMode: { value: 'read-only', updatedAt: 200 }, modelSelection: { value: ref, updatedAt: 200 },
      } });
  });

  it('retains known Connected selection from predecessor metadata with additive fields', async () => {
    const serviceKey = 'happier.test/service';
    mocks.fetchSessionById.mockResolvedValue({ ...session, metadataLayoutVersion: 0,
      metadata: JSON.stringify({ path: '/owner/checkout', machineId: 'machine-1',
        connectedServices: { v: 2, retiredCarrier: true, bindingsByServiceId: {
          [serviceKey]: { source: 'connected', selection: 'profile', profileId: 'saved-profile', retiredSelection: true },
        } },
      }), ownerMetadata: undefined });
    const resolved = await resolveWorkflowSessionConversation({ credentials, sessionId, machineId: 'machine-1' });
    expect(resolved?.runtimeSelection).toMatchObject({ connectedServices: { v: 2, bindingsByServiceId: {
      [serviceKey]: { source: 'connected', selection: 'profile', profileId: 'saved-profile' },
    } } });
    expect(resolved?.runtimeSelection?.connectedServices).not.toHaveProperty('retiredCarrier');
    expect(resolved?.runtimeSelection?.connectedServices?.bindingsByServiceId[serviceKey]).not.toHaveProperty('retiredSelection');
  });

  it.each(['claude', 'another-agent'])('reads retained config catalog fields only for the current Agent (%s)', async agentId => {
    let written: Metadata = createTestMetadata({ path: '/owner/checkout', host: 'test', machineId: 'machine-1',
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } });
    await publishSessionControlsMetadataBestEffort({
      session: { updateMetadata: updater => { written = updater(written); } },
      sessionConfigOptionsState: { v: 1, agentId, updatedAt: 200,
        configOptions: [{ id: 'quality', name: 'Quality', type: 'string', currentValue: 'high' }] },
    });
    const catalog = written.sessionConfigOptionsV1!;
    mocks.fetchSessionById.mockResolvedValue({ ...session, metadataLayoutVersion: 0,
      metadata: JSON.stringify({ ...written,
        sessionConfigOptionsV1: { ...catalog, retiredCatalogField: true,
          configOptions: catalog.configOptions.map(option => ({ ...option, retiredOptionField: true })) },
      }), ownerMetadata: undefined });
    const resolved = await resolveWorkflowSessionConversation({ credentials, sessionId, machineId: 'machine-1' });
    expect(resolved).not.toBeNull();
    if (agentId === 'claude') {
      expect(resolved?.runtimeSelection).toMatchObject({ sessionConfigOptionOverrides: {
        v: 1, updatedAt: 200, overrides: { quality: { updatedAt: 200, value: 'high' } },
      } });
    } else {
      expect(resolved?.runtimeSelection).not.toHaveProperty('sessionConfigOptionOverrides');
    }
  });

  it('projects authoritative workflow Session origin and depth from the Session record', async () => {
    mocks.fetchSessionById.mockResolvedValue({ ...session, origin: { kind: 'run_step', runId: 'run-1' }, workDepth: 3 });
    await expect(resolveWorkflowSessionConversation({ credentials, sessionId, machineId: 'machine-1' }))
      .resolves.toMatchObject({ origin: { kind: 'run_step', runId: 'run-1' }, workDepth: 3 });
  });

  it('refuses missing owner metadata rather than using presentation or plaintext as owner authority', async () => {
    const refused: unknown[] = [];
    mocks.fetchSessionById.mockResolvedValue({ ...session, ownerMetadata: undefined,
      metadata: JSON.stringify({ v: 1, summary: { text: '/invented/path', updatedAt: 1 } }) });
    await expect(resolveWorkflowSessionConversation({ credentials, sessionId, machineId: 'machine-1',
      onUnavailable: (details) => { refused.push(details); } })).resolves.toBeNull();
    expect(refused).toMatchObject([{ reason: 'owner_metadata_unavailable' }]);
    mocks.fetchSessionById.mockResolvedValue({ ...session, ownerMetadata: { t: 'encrypted', c: 'invalid' } });
    await expect(resolveWorkflowSessionConversation({ credentials, sessionId, machineId: 'machine-1',
      onUnavailable: (details) => { refused.push(details); } })).resolves.toBeNull();
    expect(refused).toMatchObject([{ reason: 'owner_metadata_unavailable' }, { reason: 'owner_metadata_unavailable' }]);
  });

  it.each([
    ['session_unavailable', null],
    ['workspace_unavailable', { ...session, ownerMetadata: { t: 'plain', v: { v: 1, workspace: { machineId: 'machine-1' } } } }],
    ['account_scope_unavailable', { ...session, encryptionMode: 'e2ee', dataEncryptionKey: null }],
  ])('reports authenticated reuse reader check %s without changing its null refusal', async (reason, record) => {
    mocks.fetchSessionById.mockResolvedValue(record);
    const refused: unknown[] = [];
    await expect(resolveWorkflowSessionConversation({ credentials, sessionId, machineId: 'machine-1',
      onUnavailable: (details) => { refused.push(details); } })).resolves.toBeNull();
    expect(refused).toMatchObject([{ reason }]);
  });
  it('reports authenticated reuse reader check session_identity_mismatch for a prefix that resolves to another exact id', async () => {
    vi.mocked(axios.get).mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v2/sessions' || path === '/v2/sessions/archived') return { status: 200,
        data: { sessions: path.endsWith('/archived') ? [] : [createCompactSessionListRowFixture(createSessionNotificationContextFixture(sessionId))],
          nextCursor: null, hasNext: false } };
      throw new Error(`Unexpected Session lookup read: ${path}`);
    });
    const refused: unknown[] = [];
    await expect(resolveWorkflowSessionConversation({ credentials, sessionId: 'c123', machineId: 'machine-1',
      onUnavailable: (details) => { refused.push(details); } })).resolves.toBeNull();
    expect(refused).toMatchObject([{ reason: 'session_identity_mismatch', expected: { ids: ['c123'] }, observed: { ids: [sessionId] } }]);
  });

  it('accepts only the origin input owner withdrawal answer and never infers it from absence', async () => {
    mocks.callSessionRpc.mockResolvedValue('withdrawn');
    await expect(withdrawWorkflowOriginSessionInput({ credentials, sessionId, machineId: 'machine-1', localInputId: 'step-1' }))
      .resolves.toBe('withdrawn');
    mocks.callSessionRpc.mockResolvedValue('dispatched');
    await expect(withdrawWorkflowOriginSessionInput({ credentials, sessionId, machineId: 'machine-1', localInputId: 'step-1' }))
      .resolves.toBe('dispatched');
    mocks.callSessionRpc.mockResolvedValue({ ok: false, error: 'unsupported' });
    await expect(withdrawWorkflowOriginSessionInput({ credentials, sessionId, machineId: 'machine-1', localInputId: 'step-1' }))
      .rejects.toMatchObject({ code: 'workflow_origin_input_withdrawal_unavailable' });
    mocks.fetchSessionById.mockResolvedValue(null);
    await expect(withdrawWorkflowOriginSessionInput({ credentials, sessionId, machineId: 'machine-1', localInputId: 'step-1' }))
      .rejects.toMatchObject({ code: 'workflow_conversation_unavailable' });
  });

  it('requests only the dispatched origin exact turn and keeps non-current replies unresolved', async () => {
    mocks.callSessionRpc.mockResolvedValue({ ok: true, status: 'cancelled', sessionId, localId: 'step-1' });
    await expect(cancelDispatchedWorkflowOriginSessionInput({ credentials, sessionId, machineId: 'machine-1', localInputId: 'step-1' }))
      .resolves.toBeUndefined();
    expect(mocks.callSessionRpc).toHaveBeenLastCalledWith(expect.objectContaining({
      request: { sessionId, localId: 'step-1' },
    }));
    mocks.callSessionRpc.mockResolvedValue({ ok: false, status: 'notCurrent', sessionId, localId: 'step-1' });
    await expect(cancelDispatchedWorkflowOriginSessionInput({ credentials, sessionId, machineId: 'machine-1', localInputId: 'step-1' }))
      .rejects.toMatchObject({ code: 'workflow_origin_input_stop_unavailable' });
  });
});

describe('production daemon Workflow bootstrap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('derives workflow serverIdentityId once identically for coordinator and recovery wiring in startDaemon', async () => {
    const source = await readFile(fileURLToPath(new URL('../startDaemon.ts', import.meta.url)), 'utf8');
    expect(source).toContain('const resolveWorkflowHomeServerIdentityId = (): string | undefined =>');
    expect(source).toContain('managedPolicyHomeId ?? resolveBoundHomeServerIdentityId() ?? undefined;');
    const coordinatorMatch = source.match(/createWorkflowRunCoordinatorForMachine:[\s\S]*?createWorkflowRecoveryForMachine:/u);
    const recoveryMatch = source.match(/createWorkflowRecoveryForMachine:[\s\S]*?prepareApiMachineForSessions:/u);
    expect(coordinatorMatch?.[0]).toContain('const workflowServerIdentityId = resolveWorkflowHomeServerIdentityId();');
    expect(coordinatorMatch?.[0]).toContain('...(workflowServerIdentityId ? { serverIdentityId: workflowServerIdentityId } : {})');
    expect(coordinatorMatch?.[0]).not.toContain('...(managedPolicyHomeId ? { serverIdentityId: managedPolicyHomeId } : {})');
    expect(recoveryMatch?.[0]).toContain('const workflowServerIdentityId = resolveWorkflowHomeServerIdentityId();');
    expect(recoveryMatch?.[0]).toContain('...(workflowServerIdentityId ? { serverIdentityId: workflowServerIdentityId } : {})');
  });

  it.each(['published', 'explicit', 'replacement'] as const)('reads credentialed currentness through the %s endpoint', async target => {
    const published = 'http://127.0.0.1:43187';
    const admitted = 'http://127.0.0.1:43188';
    const endpoint = target === 'published' ? published : admitted;
    const release = publishServerHttpRuntimeOrigin(published, 'iroh');
    const tokenId = '8f250f0e-4f31-4f7d-8f68-61638b73b526';
    const request = vi.spyOn(axios, 'request').mockImplementation(async request => {
      const url = new URL(String(request.url));
      if (url.origin !== endpoint) throw new Error('Workflow currentness endpoint is unreachable');
      expect(url.pathname).toBe(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1);
      return { status: 200, data: { tokens: [{ tokenId, label: PrivateLabelReadV1Schema.parse({ content: { t: 'plain', v: 'automation' }, recipientEnvelope: null }), displayPrefix: 'hap_v1_8f250f0e',
        createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, expiresAt: null,
        hasEncryptionAccess: false, hasUnattendedTeamAccess: false, grant: API_TOKEN_FULL_GRANT_V1,
        parentTokenId: null, activeChildCount: 0, embedConfig: null }] } };
    });
    let releaseReplacement: (() => void) | undefined;
    try {
      const current = createCredentialedWorkflowAcceptedAuthorizationCurrentness({
        credentials: { token: 'token', encryption: null }, accountId: 'account-1',
        ...(target === 'explicit' ? { serverHttpBaseUrl: admitted } : {}),
      });
      if (target === 'replacement') releaseReplacement = publishServerHttpRuntimeOrigin(admitted, 'iroh');
      await expect(current({ authorization: { admittedPermissionCeiling: 'default',
        principal: { kind: 'api', accountId: 'account-1', principalId: 'account-1', credentialId: tokenId } } }))
        .resolves.toBe(true);
      expect(request).toHaveBeenCalled();
    } finally {
      request.mockRestore();
      releaseReplacement?.();
      release();
    }
  });

  it('keeps a transport failure unknown and still refuses an authoritative missing token', async () => {
    const failure = new Error('authorization transport disconnected');
    let unavailable = true;
    const isCurrent = createWorkflowAcceptedAuthorizationCurrentness({
      accountId: 'account-1',
      listAccountApiTokens: async () => {
        if (unavailable) throw failure;
        return { tokens: [] };
      },
      resolveCurrentPluginOccurrenceId: async () => null,
      isMediatedSourceCurrent: async () => false,
    });
    const authorization = { admittedPermissionCeiling: 'default' as const,
      principal: { kind: 'api' as const, accountId: 'account-1', principalId: 'account-1', credentialId: 'missing-token' } };
    await expect(isCurrent({ authorization })).rejects.toBe(failure);
    unavailable = false;
    await expect(isCurrent({ authorization })).resolves.toBe(false);
  });

  it('retains accepted Session attribution after its origin disappears, without bypassing source revocation', async () => {
    mocks.fetchSessionById.mockResolvedValue(null);
    const isCurrent = createWorkflowAcceptedAuthorizationCurrentness({
      accountId: 'account-1',
      listAccountApiTokens: async () => ({ tokens: [] }),
      resolveCurrentPluginOccurrenceId: async () => 'current-mediator',
      isMediatedSourceCurrent: async () => false,
    });
    const principal = { kind: 'session' as const, sessionId: 'deleted-origin-session' };
    await expect(isCurrent({ authorization: { admittedPermissionCeiling: 'default', principal } }))
      .resolves.toBe(true);
    await expect(isCurrent({ authorization: { admittedPermissionCeiling: 'default', principal,
      sourceAuthority: { mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:binding-1',
        sourceRevisionOrEpoch: '4:7', remoteApprovalMaxScope: 'session' } } }))
      .resolves.toBe(false);
  });

  it('revalidates API and mediated-source admission while retaining trusted plugin attribution', async () => {
    const tokenId = '8f250f0e-4f31-4f7d-8f68-61638b73b526';
    const listAccountApiTokens = vi.fn(async (): Promise<AccountApiTokensListActionOutputV1> => ({
      tokens: [{
        tokenId,
        label: { content: { t: 'plain', v: 'automation' }, recipientEnvelope: null },
        displayPrefix: 'hap_v1_8f250f0e',
        createdAt: '2026-01-01T00:00:00.000Z',
        lastUsedAt: null,
        expiresAt: '2026-01-03T00:00:00.000Z',
        hasEncryptionAccess: false,
        hasUnattendedTeamAccess: false,
        grant: API_TOKEN_FULL_GRANT_V1,
        parentTokenId: null,
        activeChildCount: 0,
        embedConfig: null,
      }],
    }));
    const resolveCurrentPluginOccurrenceId = vi.fn(
      async (): Promise<string | null> => 'generation-1',
    );
    const pluginSourceCustody = {
      kind: 'development' as const,
      registeredRootId: 'happier-example-root',
    };
    const isMediatedSourceCurrent = vi.fn(async (): Promise<boolean> => true);
    const isCurrent = createWorkflowAcceptedAuthorizationCurrentness({
      accountId: 'account-1',
      listAccountApiTokens,
      resolveCurrentPluginOccurrenceId,
      isMediatedSourceCurrent,
      now: () => Date.parse('2026-01-02T00:00:00.000Z'),
    });

    await expect(isCurrent({
      authorization: {
        admittedPermissionCeiling: 'default',
        principal: { kind: 'api', accountId: 'account-1', principalId: 'account-1', credentialId: tokenId },
      },
    })).resolves.toBe(true);
    await expect(isCurrent({
      authorization: {
        admittedPermissionCeiling: 'default',
        principal: { kind: 'api', accountId: 'account-2', principalId: 'account-2', credentialId: tokenId },
      },
    })).resolves.toBe(false);
    await expect(isCurrent({
      authorization: {
        admittedPermissionCeiling: 'default',
        principal: { kind: 'api', accountId: 'account-1', principalId: 'other-principal', credentialId: tokenId },
      },
    })).resolves.toBe(false);
    const afterExpiry = createWorkflowAcceptedAuthorizationCurrentness({
      accountId: 'account-1',
      listAccountApiTokens,
      resolveCurrentPluginOccurrenceId,
      isMediatedSourceCurrent,
      now: () => Date.parse('2026-01-04T00:00:00.000Z'),
    });
    await expect(afterExpiry({
      authorization: {
        admittedPermissionCeiling: 'default',
        principal: { kind: 'api', accountId: 'account-1', principalId: 'account-1', credentialId: tokenId },
      },
    })).resolves.toBe(false);
    await expect(isCurrent({
      authorization: {
        admittedPermissionCeiling: 'default',
        principal: { kind: 'plugin', pluginId: 'happier.example', sourceCustody: pluginSourceCustody },
      },
    })).resolves.toBe(true);
    await expect(isCurrent({
      authorization: {
        admittedPermissionCeiling: 'default',
        principal: { kind: 'plugin', pluginId: 'happier.example',
          sourceCustody: { ...pluginSourceCustody, registeredRootId: 'retired-example-root' } },
      },
    })).resolves.toBe(true);
    await expect(isCurrent({
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    })).resolves.toBe(true);
    await expect(isCurrent({
      authorization: {
        admittedPermissionCeiling: 'read-only',
        principal: { kind: 'host' },
        sourceAuthority: {
          mediatorPluginId: 'happier.channels',
          sourceRef: 'channels:binding:binding-1',
          sourceRevisionOrEpoch: '4:7',
          remoteApprovalMaxScope: 'session',
        },
      },
    })).resolves.toBe(true);
    isMediatedSourceCurrent.mockResolvedValueOnce(false);
    await expect(isCurrent({
      authorization: {
        admittedPermissionCeiling: 'read-only',
        principal: { kind: 'host' },
        sourceAuthority: {
          mediatorPluginId: 'happier.channels',
          sourceRef: 'channels:binding:binding-1',
          sourceRevisionOrEpoch: '4:7',
          remoteApprovalMaxScope: 'session',
        },
      },
    })).resolves.toBe(false);
    resolveCurrentPluginOccurrenceId.mockResolvedValueOnce(null);
    await expect(isCurrent({
      authorization: {
        admittedPermissionCeiling: 'read-only',
        principal: { kind: 'host' },
        sourceAuthority: {
          mediatorPluginId: 'happier.channels',
          sourceRef: 'channels:binding:binding-1',
          sourceRevisionOrEpoch: '4:7',
          remoteApprovalMaxScope: 'session',
        },
      },
    })).resolves.toBe(false);
    expect(listAccountApiTokens).toHaveBeenCalledTimes(2);
    expect(resolveCurrentPluginOccurrenceId).toHaveBeenCalledTimes(3);
    expect(isMediatedSourceCurrent).toHaveBeenCalledTimes(2);
  });

  it('observes an exact Session input without requiring an execution provider handle', async () => {
    const execute = vi.fn();
    const observeSession = vi.fn(async () => ({
      ok: true as const,
      sessionId: 'session-1',
      localId: 'input-1',
      result: { kind: 'final_text' as const, text: 'done' },
    }));
    const observe = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token' } as never,
      machineId: 'machine-1',
      actionExecutor: { execute } as never,
      observeSession,
      cancelSession: vi.fn(),
      now: () => 123,
    });

    await expect(observe({
      terminalParent: true,
      cancellationRequested: false,
      progress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'step', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: '2aaf1a39-4c48-4904-83a4-7eae318dfc2c',
        execution: { kind: 'session', sessionId: 'session-1', localInputId: 'input-1' },
      },
    })).resolves.toEqual({ kind: 'completed', result: 'done' });
    expect(observeSession).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-1', localId: 'input-1', snapshotAtMs: 123,
    }));
    expect(execute).not.toHaveBeenCalled();
  });

  it('keeps Session turn cancellation-request custody unresolved until the exact turn is terminal', async () => {
    const sessionId = 'c111111111111111111111111';
    mocks.answerCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    mocks.fetchSessionById.mockResolvedValue(createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
      metadata: JSON.stringify({ machineId: 'machine-1', path: '/repo' }) }));
    const observeSession = vi.fn(async () => ({
      ok: true as const,
      sessionId,
      localId: 'input-1',
      result: { kind: 'pending' as const },
    }));
    const cancelSession = vi.fn(async () => ({ kind: 'turn_cancel_requested' as const }));
    const observe = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token', encryption: null },
      machineId: 'machine-1',
      actionExecutor: { execute: vi.fn() } as never,
      observeSession,
      cancelSession,
      now: () => 123,
    });

    await expect(observe({
      terminalParent: false,
      cancellationRequested: true,
      progress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'step', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: '2aaf1a39-4c48-4904-83a4-7eae318dfc2c',
        workspace: { descriptor: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        execution: { kind: 'session', sessionId, localInputId: 'input-1' },
      },
    })).resolves.toMatchObject({
      kind: 'unresolved',
      code: 'session_input_turn_cancel_requested',
      waitForCompletion: expect.any(Function),
    });
    expect(cancelSession).toHaveBeenCalledOnce();
  });

  it('uses only exact Execution Run get and stop owners for pending terminal custody', async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce({ ok: true, result: { run: true } })
      .mockResolvedValueOnce({ ok: true, result: { status: 'stopped' } });
    const observeRun = vi.fn(async ({ get }: Readonly<{ get: (request: Readonly<{ runId: string; includeStructured: false }>) => Promise<unknown> }>) => {
      await get({ runId: 'execution-run-1', includeStructured: false });
      return { kind: 'pending' as const };
    });
    const observe = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token' } as never,
      machineId: 'machine-1',
      actionExecutor: { execute } as never,
      observeRun: observeRun as never,
    });

    await expect(observe({
      terminalParent: true,
      cancellationRequested: false,
      progress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'step', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: '2aaf1a39-4c48-4904-83a4-7eae318dfc2c',
        execution: { kind: 'detached_run', runId: 'execution-run-1', localInputId: 'input-1', runtimeSelection: {} },
      },
    })).resolves.toEqual({ kind: 'unresolved', code: 'workflow_outcome_unresolved' });
    expect(execute.mock.calls.map(([actionId]) => actionId)).toEqual([
      'execution.run.get',
      'execution.run.stop',
      'execution.run.get',
    ]);
    expect(execute).toHaveBeenNthCalledWith(1, 'execution.run.get', {
      sessionId: null, runId: 'execution-run-1', includeStructured: false,
    }, expect.objectContaining({ executionRunTargetMachineId: 'machine-1' }));
    expect(execute).toHaveBeenNthCalledWith(2, 'execution.run.stop', {
      sessionId: null, runId: 'execution-run-1',
    }, expect.objectContaining({ executionRunTargetMachineId: 'machine-1' }));
    expect(execute.mock.calls[1]?.[2]).not.toHaveProperty('signal');
    expect(execute.mock.calls[2]?.[2]).not.toHaveProperty('signal');
  });

  it('resolves stop custody from the definitive exact-input observation after the host accepts the stop', async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce({ ok: true, result: { run: 'active' } })
      .mockResolvedValueOnce({ ok: true, result: { status: 'stopped' } })
      .mockResolvedValueOnce({ ok: true, result: { run: 'cancelled' } });
    const observeRun = vi.fn(async ({ get }: Readonly<{ get: (request: Readonly<{ runId: string; includeStructured: false }>) => Promise<unknown> }>) => {
      const response = await get({ runId: 'execution-run-1', includeStructured: false });
      return response && typeof response === 'object' && (response as { run?: unknown }).run === 'cancelled'
        ? { kind: 'cancelled' as const, code: 'execution_run_input_cancelled' }
        : { kind: 'pending' as const };
    });
    const observe = createWorkflowInvocationRecoveryObserver({
      credentials: { token: 'token' } as never,
      machineId: 'machine-1',
      actionExecutor: { execute } as never,
      observeRun: observeRun as never,
    });

    await expect(observe({
      terminalParent: false,
      cancellationRequested: true,
      progress: {
        kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'step', scope: [] },
        blockKind: 'step',
        attempt: '0',
        logicalInvocationRecordId: '2aaf1a39-4c48-4904-83a4-7eae318dfc2c',
        execution: { kind: 'detached_run', runId: 'execution-run-1', localInputId: 'input-1', runtimeSelection: {} },
      },
    })).resolves.toEqual({ kind: 'cancelled', code: 'execution_run_input_cancelled' });
    expect(execute.mock.calls.map(([actionId]) => actionId)).toEqual([
      'execution.run.get',
      'execution.run.stop',
      'execution.run.get',
    ]);
  });
});
