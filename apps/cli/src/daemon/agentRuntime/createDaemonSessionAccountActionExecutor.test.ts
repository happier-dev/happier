import { randomUUID } from 'node:crypto';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { verifyExternalActionApprovalInputV1, verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { NO_TEAM_CAPABILITIES_V1 } from '@happier-dev/protocol/teams/capabilities';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { buildManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import axios from 'axios';
import { stubUndiciFetch } from '@/testkit/http/stubUndiciFetch';
import { beforeEach, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ActionDefinitionV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { buildCrewArtifactHeaderV1, CrewArtifactV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { ProjectSourcesMoveToTeamOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecs';
import { AgentRuntimeDaemonServiceRequestV1Schema, type AgentRuntimeDaemonServiceRequestV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createCliSettingsDeclarationAction } from '@/session/actions/settingsDeclarationAction';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createDaemonSessionAccountActionExecutor } from './createDaemonSessionAccountActionExecutor';
import { createDaemonSessionAccountActionAuthorizationPreparer } from '../startup/createDaemonSessionAccountActionAuthorizationPreparer';
import { createPlainProjectAccountRefRow, createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import nacl from 'tweetnacl';
import { deriveMachineInstallationMlDsa65PublicKey, verifyMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';
import { mintExternalActionExecutionAuthorization, projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import {
  computeExternalActionRequestEnvelopeDigestV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, ExternalActionRequestEnvelopeV1Schema,
  ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, ExternalActionMachineBootstrapV1Schema,
  externalActionExecutionAuthorizationRequestSchemaForActionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { AccountProfileResponseSchema, AccountSettingsSchema, projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { MachineReachV1Schema } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { prepareExternalActionRequesterAccountAuthorization } from '@/api/externalActionExecutionAuthorization';
import { ManagedMachineActionInputSchemasV1, ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { fixture as nativeFixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createDaemonManagedMachineActionAdapter } from '../startup/managedMachineActionAdapter';
import { createManagedProviderOperationAuthority } from '../connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createConnectedAccountPurposeBindingOwner } from '../connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthSubjectRegistry } from '../connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { configuration } from '@/configuration';
import { updateSettings } from '@/persistence';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/rpc/socket';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { tmpdir } from 'node:os';
import { resolveExternalActionMachineTarget } from '../externalActions/reconcileExternalActionTarget';
import { registerActionSpecRpcHandlers } from '@/rpc/handlers/registerActionSpecRpcHandlers';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { ApprovalRequestV2Schema, StoredApprovalRequestSchema, type StoredApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { projectRequesterAgentStartPolicyV1 } from '@/daemon/sessionEncryption/requesterAgentStartPolicy';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createClientActionReverseDispatcher } from '@/session/actions/clientActionReverseDispatch';
import { executeAdmittedClientActionChild } from '@/session/actions/admittedClientActionChildren';
import { createHostExternalSessionActionAdapter } from '@/session/actions/externalSessions/hostExternalSessionActionTransport';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '../externalActions/daemonExternalActionTargetResolver';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { registerApprovalRpcHandlers } from '@/rpc/handlers/approvals';
import * as installationStore from '@/daemon/identity/store';
import { RPC_METHODS, UiActionDispatchRequestV1Schema } from '@happier-dev/protocol';
import { sessionUiActionClientRpcMethod } from '@happier-dev/protocol/actions/clientDispatchV1';
import { resolveApprovalExecutor, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { logger } from '@/ui/logger';
import { REVIEW_COMMENT_PRINCIPAL_HEADER_V1, ReviewCommentPrincipalHeaderV1Schema, createReviewCommentPrincipalSigningInputV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { splitReviewCommentV1, sealReviewCommentSensitiveEnvelopeV1 } from '@happier-dev/protocol/reviews/comments/content';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { readPluginInstallApprovalPendingReview, resolveApprovalRequestApproveAdmission } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';
import { createDaemonPluginChangeService } from '@/plugins/daemon/changeService';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { hashPrivateBearer } from '@/daemon/privateBearerFile';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY,
  createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority,
  removeAgentRuntimeDaemonServiceAuthorityIfOwned } from './sessionBridgeAuthorization';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createDiscussionActionDeps } from '@/discussions/discussionActionDeps';
import { DiscussionSummaryV1Schema } from '@happier-dev/protocol/discussions/models';
import { DiscussionAgentCreateRequestV1Schema, DiscussionAgentPostRequestV1Schema,
  type DiscussionAgentPublisherRequestV1 } from '@happier-dev/protocol/discussions/api';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { fetchAccountProfile } from '@/api/accountProfile';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { sealSessionStoredContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionStoredContentCodec';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { VoiceRunActionDispatchRequestV1Schema, voiceRunActionClientRpcMethod } from '@happier-dev/protocol/actions/clientDispatchV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import type { SessionCreationCorrespondenceV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const processIdentityBoundary = vi.hoisted(() => vi.fn());
// Process inspection is the OS boundary. Tests that do not configure the
// override retain the real implementation.
vi.mock('@/daemon/processIdentity', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/daemon/processIdentity')>();
  return { ...original, readProcessIdentityByPid: (...args: Parameters<typeof original.readProcessIdentityByPid>) => {
    const override = processIdentityBoundary.getMockImplementation();
    return override ? override(...args) : original.readProcessIdentityByPid(...args);
  } };
});

type Operation = Extract<AgentRuntimeDaemonServiceRequestV1['operation'], { kind: 'action.execute' }>;
const operation: Operation = {
  kind: 'action.execute', requestId: 'request-1', actionId: 'notifications.notify_me', input: { message: 'Finished' },
  witness: { turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 2,
    agentStartCaller: { kind: 'session', sessionId: 'bob-session', starterDepth: 1, turnDepth: 2 } },
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); processIdentityBoundary.mockReset();
  resetActiveAccountSettingsSnapshotForTests(); });

/** The admitted credential and Account mode that open the caller Session's plain owner metadata at admission. */
function plainSessionAdmission(token: string) {
  return { credentials: { token, encryption: null } as const, readAccountEncryptionMode: async () => 'plain' as const };
}

/** Bob's plain Session as Home returns it; its owner metadata carries the approval profile. */
function ownedSessionRecord(owner: Readonly<{ approvalProfileId?: string; workspaceId?: string; path?: string; workspaceWrites?: 'allow' | 'deny' }> = {}, token = 'alice-daemon-token', machineId = 'alice-machine') {
  const fields = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: plainSessionAdmission(token).credentials, accountEncryptionMode: 'plain',
    storedContentMode: 'plain', metadata: { ...createTestMetadata({ machineId, permissionMode: 'default' }), ...owner }, agentState: null });
  return { ...createSessionRecordFixture({ id: 'bob-session', share: null }), encryptionMode: 'plain',
    effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata };
}

function missingTranscriptMessage() {
  return Object.assign(new Error('Message not found'), {
    isAxiosError: true,
    response: { status: 404, data: { error: 'Message not found' } },
  });
}

function acceptApprovalResult(body: object, publications: Set<string>) {
  const localId: unknown = Reflect.get(body, 'localId');
  expect(body).toMatchObject({
    localId: expect.stringMatching(/^approval-result:/),
    messageRole: 'user',
    requestedAction: { v: 1, kind: 'enqueue' },
    content: { t: 'plain' },
  });
  if (typeof localId !== 'string') throw new Error('Missing approval result local ID');
  const didWrite = !publications.has(localId);
  publications.add(localId);
  return { status: 200, data: { didWrite, message: { localId } } };
}

/** Seed the approving device's CAS before testing the separate origin replay RPC. */
function approveWithoutAutomationChecks(request: StoredApprovalRequestV2) {
  const updatedAtMs = request.updatedAtMs + 1;
  const decision = { kind: 'approve' as const, decidedAtMs: updatedAtMs, authority: 'present_user' as const };
  const checks = request.automaticChecks;
  if (checks) expect(checks).toMatchObject({
    phase: 'consent', selectionStatus: 'ready', humanApprovalRequired: true, selected: [], consents: [],
  });
  return ApprovalRequestV2Schema.parse({ ...request, status: 'approved', updatedAtMs, decision,
    ...(checks ? { automaticChecks: { ...checks, phase: 'passed', humanDecision: decision } } : {}) });
}

function createHarness(prepareExternalActionAuthorization?: Parameters<typeof createDaemonSessionAccountActionExecutor>[0]['prepareExternalActionAuthorization']) {
  const delivered: unknown[] = [];
  let current: (() => Promise<boolean>) | undefined;
  const params = {
    serverId: 'alice-home', serverHttpBaseUrl: 'https://alice-home.test', token: 'alice-daemon-token',
    ...plainSessionAdmission('alice-daemon-token'),
    ...(prepareExternalActionAuthorization ? { prepareExternalActionAuthorization } : {}),
    createExecutor: (_depth: (turnId?: string) => number | undefined, isCallerCurrent: () => Promise<boolean>) => {
      current = isCallerCurrent;
      return createActionExecutor({
        ...createCliActionDeps({ token: 'alice-daemon-token', sessionId: '', mode: 'plain', ctx: null }),
        // Account notification delivery is an external network boundary.
        notificationsNotifyMe: async (input, context) => {
          delivered.push({ input, context });
          return { attemptedChannels: 1, deliveredChannels: 1 };
        },
      });
    },
  };
  return { execute: createDaemonSessionAccountActionExecutor(params), delivered,
    isCallerCurrent: () => current?.() };
}

describe('daemon Session Account authority', () => {
  it('keeps only the catalog title when the daemon settles a forwarded Session Allow', async () => {
    const admittedSession = ownedSessionRecord();
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: admittedSession } });
    const inputSecret = 'fixture-daemon-forwarded-secret';
    const actionId = 'account.name.set';
    const names: (string | null)[] = [];
    type DaemonOptions = Parameters<typeof createDaemonSessionAccountActionExecutor>[0];
    type StageTranscriptMessage = NonNullable<DaemonOptions['daemonSessionMutationCustody']>['stageTranscriptMessage'];
    const stages: Parameters<StageTranscriptMessage>[0][] = [];
    const execute = createDaemonSessionAccountActionExecutor({
      serverId: 'alice-home', serverHttpBaseUrl: 'https://alice-home.test', token: 'alice-daemon-token',
      ...plainSessionAdmission('alice-daemon-token'),
      daemonSessionMutationCustody: {
        async stageTranscriptMessage(row) {
          stages.push(row);
          return { persisted: true, delivered: false };
        },
      },
      createExecutor: () => createActionExecutor({
        readActionsSettings: () => normalizeActionsSettingsV1({
          v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
        }),
        readSessionApprovalConsents: async () => ({ sessionId: 'bob-session', rows: [
          { actionId, audience: 'agent', mode: 'allowed' },
        ] }),
        homeDomainAction: async ({ input }) => {
          const { name } = getActionSpec(actionId).inputSchema.parse(input);
          names.push(name);
          return { name, firstName: name, lastName: null, timestamp: 1 };
        },
      }),
    });
    const toolCallId = `caller-tool-${inputSecret}`;
    const result = await execute({ ...operation, actionId, toolCallId, input: { name: inputSecret } },
      { sessionId: 'bob-session', isCurrent: async () => true });
    expect(result).toMatchObject({ ok: true, allowedInSession: true });
    expect(names).toEqual([inputSecret]);
    expect(stages).toHaveLength(1);
    expect(stages[0]).toMatchObject({
      sessionId: 'bob-session', admittedSession: { id: admittedSession.id, encryptionMode: 'plain' },
      localId: expect.stringMatching(/^allowed-action:[0-9a-f-]{36}$/), messageRole: 'event', awaitDelivery: false,
      payload: { role: 'agent', content: { type: 'acp', data: { type: 'event', data: {
        type: 'allowed-action', actionId, title: 'Set your name', outcome: 'done',
      } } } },
    });
    expect(JSON.stringify(stages[0])).not.toContain(inputSecret);
  });

  function controllerWorkspaceFixture() {
    const token = 'controller-agent-token';
    const machineId = 'controller-machine';
    const workspace = { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'guest-checkout',
      managedId: 'guest', controller: { machineId, installationId: 'installation' }, rootPath: '/workspace/checkout' } as const;
    const ownerMetadata = {
      sessionCreationCorrespondenceV1: {
        v: 1,
        sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'controller-agent' }),
        recipe: {
          execution: { machineId, directory: { kind: 'path', path: workspace.rootPath } },
          organization: { folderId: null, tagIds: [] },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
          modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null,
          configuration: null, connectedServices: null, capabilitySelection: null, transcriptStorage: null,
          terminal: null, agentSessionStartupInstructionsMarkerV1: null, checkout: null,
          inPlaceWorkspace: { ...workspace, agent: 'controller' },
        },
      } satisfies SessionCreationCorrespondenceV1,
    };
    return { token, machineId, workspace, ownerMetadata };
  }

  it('binds controller Agent file Actions to the admitted guest checkout before signing', async () => {
    const { token, machineId, workspace, ownerMetadata } = controllerWorkspaceFixture();
    const record = ownedSessionRecord({ workspaceId: workspace.workspaceId, ...ownerMetadata }, token, machineId);
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: record } });
    const prepared: unknown[] = [];
    const execute = createDaemonSessionAccountActionExecutor({
      ...plainSessionAdmission(token), token, machineId, serverId: 'home', serverHttpBaseUrl: 'https://controller-agent.test',
      // Home signing is the transport boundary. No effect is admitted here.
      prepareExternalActionAuthorization: async ({ operation }) => {
        prepared.push(operation.input);
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      },
      // It decides which computers a request may name and has no files to reach.
      createExecutor: () => createActionExecutor({}),
    });
    const authority = { sessionId: 'bob-session', isCurrent: async () => true };
    const read = { ...operation, surface: 'agent' as const, actionId: 'daemon.filesystem.readFile' as const };
    expect(await execute({ ...read, input: { path: 'example.txt' } }, authority)).toMatchObject({ errorCode: 'not_authenticated' });
    expect(prepared).toEqual([{ path: 'example.txt', rootPath: workspace.rootPath, workspace }]);
    expect(await execute({ ...read, input: { path: 'example.txt', rootPath: '/tmp/other' } }, authority))
      .toMatchObject({ ok: false, errorCode: 'workspace_target_unavailable' });
    expect(await execute({ ...read, actionId: 'daemon.filesystem.writeFile',
      input: { path: 'example.txt', content: 'aGk=' } }, authority))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(prepared).toHaveLength(1);
    expect(await execute({ ...read, actionId: 'daemon.filesystem.writeFile',
      input: { path: 'example.txt', content: 'aGk=', expectedHash: null } }, authority))
      .toMatchObject({ errorCode: 'not_authenticated' });
    expect(prepared[1]).toEqual({ path: 'example.txt', content: 'aGk=', expectedHash: null,
      rootPath: workspace.rootPath, workspace });
    // The tool layer fills an omitted root with the Session's own directory, which here is where the Agent runs.
    expect(await execute({ ...read, actionId: 'workspace.files.exec',
      input: { command: 'pwd', machineId, rootPath: '/tmp/project' } }, authority))
      .toMatchObject({ errorCode: 'not_authenticated' });
    expect(prepared[2]).toEqual({ command: 'pwd', machineId, rootPath: workspace.rootPath, workspace });
    // Another person's turn works in this folder too, although its Machine is named by an id only the Home can locate.
    expect(await execute({ ...read, input: { path: 'example.txt' }, witness: { ...operation.witness, actionRequestAttributionV1: {
      requestRef: 'message', requester: { serverId: 'home', accountId: 'collaborator' },
      persona: { serverId: 'home', sessionId: 'bob-session' }, origin: null } } }, authority)).toMatchObject({ errorCode: 'not_authenticated' });
    expect(prepared[3]).toEqual(prepared[0]);
    const list = { ...read, actionId: 'daemon.filesystem.listFiles' as const };
    expect(await execute({ ...list, input: { rootPath: workspace.rootPath } }, authority)).toMatchObject({ errorCode: 'not_authenticated' });
    expect(prepared[4]).toEqual({ rootPath: workspace.rootPath, workspace });
    expect(await execute({ ...list, input: { rootPath: '/tmp/other' } }, authority))
      .toMatchObject({ ok: false, errorCode: 'workspace_target_unavailable' });
    expect(prepared).toHaveLength(5);
  });

  it.each([
    { actionId: 'workspace.files.exec', input: { command: 'touch' }, denied: true },
    { actionId: 'workspace.files.replace', input: {
      operation: { kind: 'replace', matcher: { query: 'before', replacement: 'after' },
        files: [{ path: 'example.txt', expectedHash: 'a'.repeat(64) }] },
    }, denied: true },
    { actionId: 'daemon.filesystem.writeFile', input: { path: 'example.txt', content: 'aGk=', expectedHash: null }, denied: true },
    { actionId: 'workspace.files.exec', input: { command: 'git status' }, denied: false },
  ] as const)('applies the controller Session workspace policy to $actionId with $input', async ({ actionId, input, denied }) => {
    const { token, machineId, workspace, ownerMetadata } = controllerWorkspaceFixture();
    const record = ownedSessionRecord({ workspaceId: workspace.workspaceId, ...ownerMetadata, workspaceWrites: 'deny' }, token, machineId);
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: record } });
    const target = { kind: 'machine' as const, machineId };
    const execute = createDaemonSessionAccountActionExecutor({
      ...plainSessionAdmission(token), token, machineId, serverId: 'home', serverHttpBaseUrl: 'https://controller-agent.test',
      // Home signs the exact Session origin and workspace input the daemon supplies.
      prepareExternalActionAuthorization: async ({ operation: action, sessionActionOrigin }) => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: action.requestId, target, input: action.input });
        return { target, authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'proof', binding: {
          accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'home',
          machineId, custodianAccountId: 'owner', installationId: 'installation', target, accountEncryptionMode: 'plain',
          actionId: action.actionId, requestId: action.requestId, sessionActionOrigin,
          sessionActionSource: { machineId, installationId: 'installation' },
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } }) };
      },
      createExecutor: () => createActionExecutor({
        ...createCliActionDeps({ token, sessionId: '', mode: 'plain', ctx: null }),
        actionAutomations: createEmptyActionAutomationPort('owner'),
        // The guest is outside this daemon. Neither a refusal nor an approval prompt dispatches there.
        workspaceFilesExec: async () => { throw new Error('Unexpected workspace shell execution'); },
        workspaceFilesReplace: async () => { throw new Error('Unexpected workspace replacement'); },
        filesystemActionExecute: async () => { throw new Error('Unexpected filesystem write'); },
      }),
    });
    const result = await execute({ ...operation, surface: 'agent', actionId, input: StrictJsonValueSchema.parse(input) },
      { sessionId: 'bob-session', isCurrent: async () => true });
    expect(result).toMatchObject({ ok: false, errorCode: denied ? 'workspace_write_denied' : 'approvals_not_supported' });
  });

  it.each([
    { actionId: 'workspace.files.search' as const, input: { rootPath: '/home/owner/project', query: 'lantern' } },
    { actionId: 'workspace.files.replace.preview' as const, input: { rootPath: '/home/owner/project', query: 'blue', replacement: 'red' } },
    { actionId: 'daemon.filesystem.browseDirectory' as const, input: { path: '/home/owner/project' } },
  ])('has Home sign another person\u2019s $actionId only for the computer their Session works on', async ({ actionId, input }) => {
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const record = ownedSessionRecord({}, token, 'session-computer');
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: record } });
    const signed: unknown[] = [];
    const execute = createDaemonSessionAccountActionExecutor({
      ...plainSessionAdmission(token), token, machineId: 'session-computer', serverId: 'home', serverHttpBaseUrl: 'https://another-computer.test',
      // Home signing is the transport boundary. No effect is admitted here.
      prepareExternalActionAuthorization: async ({ operation }) => {
        signed.push([operation.actionId, (operation.input as { machineId?: string }).machineId]);
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      },
      createExecutor: () => createActionExecutor(createCliActionDeps({ token, sessionId: '', mode: 'plain', ctx: null })),
    });
    const read = (accountId: string, machineId: string) => execute({ ...operation, surface: 'agent', actionId,
      input: { machineId, ...input },
      witness: { ...operation.witness, actionRequestAttributionV1: { requestRef: 'message', requester: { serverId: 'home', accountId },
        persona: { serverId: 'home', sessionId: 'bob-session' }, origin: null } } },
    { sessionId: 'bob-session', isCurrent: async () => true });

    expect(await read('guest', 'second-computer')).toMatchObject({ ok: false, errorCode: 'machine_reach_denied' });
    expect(signed).toEqual([]);
    await read('owner', 'second-computer');
    await read('guest', 'session-computer');
    expect(signed).toEqual([[actionId, 'second-computer'], [actionId, 'session-computer']]);
  });

  it('admits a Session Agent’s Team setting read and write as the same requester on Home', async () => {
    const requesterId = 'team-settings-person';
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: requesterId })).toString('base64url')}.signature`;
    const { credentials, readAccountEncryptionMode } = plainSessionAdmission(token);
    const machineId = 'team-settings-machine';
    const teamId = 'team-settings';
    const serverId = 'team-settings-home';
    const target = { kind: 'machine' as const, machineId };
    const settings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: {
      'settings.set': ['agent'],
      'teams.policy.set': ['agent'],
    } } });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: settings }, version: 1 } };
      if (path === '/v1/account/profile') return { status: 200, data: AccountProfileResponseSchema.parse({ id: requesterId }) };
      if (path.endsWith('/sessions/bob-session')) return { status: 200, data: { session: ownedSessionRecord({}, token, machineId) } };
      throw new Error(`Unexpected Home read ${path}`);
    });
    let team = TeamSummaryV1Schema.parse({ id: teamId, name: 'Team Settings', description: null, logo: null,
      archivedAt: null, recovery: null, viewerRole: 'owner', capabilities: { ...NO_TEAM_CAPABILITIES_V1, manageSettings: true },
      counts: null, admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
      policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
        defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null } });
    const execute = createDaemonSessionAccountActionExecutor({ token, credentials, readAccountEncryptionMode,
      serverId, serverHttpBaseUrl: 'https://team-settings.test', machineId,
      prepareExternalActionAuthorization: async ({ operation: action, sessionActionOrigin }) => {
        expect(sessionActionOrigin.caller).toEqual(operation.witness.agentStartCaller);
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: action.requestId, target, input: action.input });
        return { target, authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'proof', binding: {
          accountId: requesterId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: serverId,
          machineId, custodianAccountId: 'installed-account', installationId: 'installation', target,
          accountEncryptionMode: 'plain', actionId: action.actionId, requestId: action.requestId, sessionActionOrigin,
          sessionActionSource: { machineId, installationId: 'installation' },
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } }) };
      },
      createExecutor: () => createActionExecutor({
        settingsDeclarationAction: createCliSettingsDeclarationAction({ credentials, serverId }),
        readActionsSettings: () => settings.actionsSettingsV1,
        actionAutomations: createEmptyActionAutomationPort(requesterId),
        // The Home HTTP boundary requires the exact action and retains Team access control.
        homeDomainAction: async ({ actionId, input, context }) => {
          const binding = context.externalActionExecutionAuthorization?.binding;
          if (binding?.actionId !== actionId) return { ok: false, errorCode: 'action_forbidden',
            error: 'action_forbidden (home_signed_authorization_rejected:effect_family)' };
          expect(binding?.accountId).toBe(requesterId);
          expect(input).toMatchObject({ teamId: expect.any(String) });
          const targetTeam = (input as { teamId: string }).teamId;
          if (targetTeam !== teamId) {
            expect(targetTeam).toBe('member-team');
            if (actionId === 'teams.policy.set') return { ok: false, errorCode: 'team_forbidden', error: 'team_forbidden' };
            expect(actionId).toBe('teams.get');
            return { ...team, id: targetTeam, viewerRole: 'member', capabilities: NO_TEAM_CAPABILITIES_V1 };
          }
          if (actionId === 'teams.policy.set') {
            expect(input).toMatchObject({ teamId, admissionMode: 'jit' });
            team = { ...team, policy: { ...team.policy, admissionMode: 'jit' } };
          } else {
            expect(actionId).toBe('teams.get');
          }
          return team;
        },
      }),
    });
    const authority = { sessionId: 'bob-session', isCurrent: async () => true };
    const write = (targetTeam: string) => execute({ ...operation, requestId: `write-${targetTeam}`, surface: 'agent',
      actionId: 'settings.set', input: { anchor: 'teams.authentication.admissionJit', value: true,
        target: { kind: 'team', serverId, teamId: targetTeam } } }, authority);
    const written = await write(teamId);
    expect(written, JSON.stringify(written)).toMatchObject({ ok: true, result: { value: true } });
    expect(team.policy.admissionMode).toBe('jit');
    await expect(write('member-team')).resolves.toMatchObject({ ok: false, errorCode: 'team_forbidden' });
  });

  it('has Home sign the Run id it gives a Workflow start of an Agent that named none', async () => {
    const token = 'start-agent-token';
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: ownedSessionRecord({}, token, 'agent-machine') } });
    const signed: unknown[] = [];
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission(token), token,
      serverId: 'start-agent-home', serverHttpBaseUrl: 'https://start-agent.test', machineId: 'agent-machine',
      // Home signing is the transport boundary. No Run is admitted here.
      prepareExternalActionAuthorization: async ({ operation }) => {
        signed.push(operation.input);
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      },
      createExecutor: () => { throw new Error('Unadmitted Workflow start'); },
    });
    const source = { kind: 'repo', workflow: 'repo:.happier/workflows/agent.yaml' };
    const start = (input: Operation['input']) => execute({ ...operation, actionId: 'workflow.run.start', input }, { sessionId: 'bob-session', isCurrent: async () => true });
    const runId = '11111111-1111-4111-8111-111111111111';
    expect(await start({ source })).toMatchObject({ ok: false, errorCode: 'not_authenticated' });
    expect(await start({ runId, source })).toMatchObject({ ok: false, errorCode: 'not_authenticated' });
    expect(signed).toEqual([{ runId: expect.stringMatching(/^[0-9a-f-]{36}$/), source }, { runId, source }]);
  });

  it('carries the Agent Session’s admitted checkout into repository Workflow authoring', async () => {
    const token = 'repo-agent-token';
    const serverHttpBaseUrl = 'https://repo-agent.test';
    const machineId = 'agent-machine';
    const read = vi.spyOn(axios, 'get').mockResolvedValue({
      status: 200, data: { session: ownedSessionRecord({ workspaceId: 'accepted-checkout' }, token, machineId) },
    });
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission(token), token,
      serverId: 'repo-agent-home', serverHttpBaseUrl, machineId,
      prepareExternalActionAuthorization: async ({ workflowTarget, sessionActionOrigin }) => {
        expect(workflowTarget).toEqual({ kind: 'machine', machineId,
          project: { machineId, directory: '/tmp/project', workspaceRefId: 'accepted-checkout' } });
        expect(sessionActionOrigin.caller).toEqual(operation.witness.agentStartCaller);
        // Home refused the signed execution before any filesystem effect.
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      },
      createExecutor: () => { throw new Error('Unadmitted Workflow write'); },
    });
    expect(await execute({ ...operation, actionId: 'workflow.definition.update', input: {
      workflow: 'repo:.happier/workflows/agent.yaml', expectedHash: 'a'.repeat(64), yaml: 'reviewed bytes',
    } }, { sessionId: 'bob-session', isCurrent: async () => true })).toMatchObject({ ok: false, errorCode: 'not_authenticated' });
    expect(read.mock.calls.filter(([url]) => url.endsWith('/sessions/bob-session'))).toHaveLength(1);
  });

  it('projects repository Workflow target from canonical raw session + metadata when wire fields are loose or blank', async () => {
    const token = 'repo-agent-fallback-token';
    const serverHttpBaseUrl = 'https://repo-agent-fallback.test';
    const machineId = 'agent-machine';
    const baseRecord = ownedSessionRecord({ path: '   ', workspaceId: 'accepted-checkout' }, token, machineId);
    const read = vi.spyOn(axios, 'get').mockResolvedValue({
      status: 200,
      data: {
        session: {
          ...baseRecord,
          workDepth: 2,
          machineId: 42,
          path: '/tmp/fallback-project',
        },
      },
    });
    let observedTarget: unknown;
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission(token), token,
      serverId: 'repo-agent-home', serverHttpBaseUrl, machineId,
      prepareExternalActionAuthorization: async ({ workflowTarget }) => {
        observedTarget = workflowTarget;
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      },
      createExecutor: () => { throw new Error('Unadmitted Workflow write'); },
    });
    expect(await execute({ ...operation, actionId: 'workflow.definition.update', input: {
      workflow: 'repo:.happier/workflows/agent.yaml', expectedHash: 'a'.repeat(64), yaml: 'reviewed bytes',
    } }, { sessionId: 'bob-session', isCurrent: async () => true })).toMatchObject({ ok: false, errorCode: 'not_authenticated' });
    expect(observedTarget).toEqual({ kind: 'machine', machineId,
      project: { machineId, directory: '/tmp/fallback-project', workspaceRefId: 'accepted-checkout' } });
    expect(read.mock.calls.filter(([url]) => url.endsWith('/sessions/bob-session'))).toHaveLength(1);
  });

  it.each([
    { nominatedMachineId: 'worker', targetMachineId: undefined },
    { nominatedMachineId: 'source', targetMachineId: undefined },
    { nominatedMachineId: 'worker', targetMachineId: 'foreign' },
    { nominatedMachineId: 'source', targetMachineId: 'foreign' },
  ])('places Agent Stop nominated on $nominatedMachineId with target $targetMachineId', async ({ nominatedMachineId, targetMachineId }) => {
    const serverId = 'srv_agent_sync';
    const serverHttpBaseUrl = 'https://agent-sync.test';
    const machineId = 'worker';
    const relationshipId = 'committed-link';
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'person', tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    const { credentials, readAccountEncryptionMode } = plainSessionAdmission(token);
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(17));
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
      version: 1, installationId: 'worker-install', createdAt: 1,
      publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'),
      privateKey: Buffer.from(keys.secretKey).toString('base64url'),
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'person' } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      return { status: 200, data: { session: ownedSessionRecord({}, token, machineId) } };
    });
    const ref = (id: string) => createPlainProjectAccountRefRow({ id, machineId: id, serverId, rootPath: `/work/${id}`, createdAtMs: 1 });
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const key = { kind: 'relationship-graph' };
    const rows = createProjectAccountRowsHttpBoundary([ref('source'), ref(machineId),
      { key, revision: 1, content: { t: 'plain', v: { key, value: { relationships: [{
        v: 1, relationshipId, controllerMachineId: 'source', alphaWorkspaceRefId: 'source', betaWorkspaceRefId: machineId,
        mode: 'keep_synced', enabled: true, createdAtMs: 1, updatedAtMs: 2, committedAtMs: 2,
        contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
      }] } } } },
    ]);
    let mint: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse> | undefined;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (url.endsWith('/execution-authorization')) {
        mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { status: 403, data: { error: 'access_denied' } };
      }
      // The source's reach decision reads its Account's routed Machine row (Home boundary).
      if (url.endsWith('/v1/machines/read-batch')) return { status: 200, data: { results: (body as { machineIds: string[] }).machineIds
        .map(id => ({ machineId: id, status: 'found', machine: { id, kind: 'persistent', active: true, activeAt: Date.now(), revokedAt: null,
          replacedByMachineId: null, managedMachineRef: null, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
          storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } })) } };
      return rows(url, body);
    });
    const execute = createDaemonSessionAccountActionExecutor({ serverId, serverHttpBaseUrl, machineId, token, credentials,
      readAccountEncryptionMode,
      prepareExternalActionAuthorization: createDaemonSessionAccountActionAuthorizationPreparer({
        credentials, requesterRuntime: null, serverHttpBaseUrl, serverId, machineId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: serverId, machineId }),
        isRuntimeCurrent: () => true, isSessionCallerCurrent: async () => true, readTrackedSessionAttribution: () => undefined,
      }),
      // The source decides the routed Stop's Machine reach before signing (review only); it never runs the Stop here.
      createExecutor: () => {
        const reviewer = createActionExecutor(createCliActionDeps({ token, sessionId: '', mode: 'plain', ctx: null }));
        return { ...reviewer, execute: () => { throw new Error('Home declined to sign the Stop'); } };
      },
    });
    const requested = await execute({ ...operation, surface: 'agent', actionId: 'workspace.sync.relationship.terminate',
      input: { relationshipId, controllerMachineId: nominatedMachineId } },
    { sessionId: 'bob-session', isCurrent: async () => true }, undefined, targetMachineId);
    if (targetMachineId) {
      expect(mint).toBeUndefined();
      expect(requested).toEqual({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' });
      return;
    }
    expect(requested).toMatchObject({ ok: false });
    expect(mint).toMatchObject({ machineId: 'source', sessionActionSource: { machineId }, envelope: {
      target: { kind: 'machine', machineId: 'source' }, input: { relationshipId, controllerMachineId: 'source' },
    } });
  });

  it.each([
    { owner: 'other-machine', minted: 'other-machine' },
    { owner: 'worker', minted: 'worker' },
    { owner: null, minted: 'worker' },
  ])('mints an Agent Stop of a Session owned by $owner for $minted, with the calling Session as source', async ({ owner, minted }) => {
    // #1060 D1: the Stop root was minted for the caller's Machine while its RPC addressed the Session's Machine.
    const serverId = 'srv_agent_stop';
    const serverHttpBaseUrl = 'https://agent-stop.test';
    const machineId = 'worker';
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'person', tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    const { credentials, readAccountEncryptionMode } = plainSessionAdmission(token);
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(23));
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
      version: 1, installationId: 'worker-install', createdAt: 1,
      publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'),
      privateKey: Buffer.from(keys.secretKey).toString('base64url'),
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'person' } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      // Another Account's Session is not readable with this Account's credential.
      if (path === '/v2/sessions/target-session') return owner === null ? { status: 404, data: { error: 'Session not found' } }
        : { status: 200, data: { session: { ...ownedSessionRecord({}, token, owner), id: 'target-session' } } };
      return { status: 200, data: { session: ownedSessionRecord({}, token, machineId) } };
    });
    let mint: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse> | undefined;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (url.endsWith('/execution-authorization')) {
        mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { status: 403, data: { error: 'access_denied' } };
      }
      return { status: 404, data: { error: 'not_found' } };
    });
    const execute = createDaemonSessionAccountActionExecutor({ serverId, serverHttpBaseUrl, machineId, token, credentials,
      readAccountEncryptionMode,
      prepareExternalActionAuthorization: createDaemonSessionAccountActionAuthorizationPreparer({
        credentials, requesterRuntime: null, serverHttpBaseUrl, serverId, machineId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: serverId, machineId }),
        isRuntimeCurrent: () => true, isSessionCallerCurrent: async () => true, readTrackedSessionAttribution: () => undefined,
      }),
      createExecutor: () => { throw new Error('Home declined to sign the Stop'); },
    });
    await execute({ ...operation, surface: 'agent', actionId: 'session.stop', input: { sessionId: 'target-session' } },
      { sessionId: 'bob-session', isCurrent: async () => true });
    // Stop decides no Machine reach, so nothing is reviewed before Home signs.
    expect(mint).toMatchObject({ machineId: minted, sessionActionSource: { machineId },
      envelope: { target: { kind: 'machine', machineId: minted }, input: { sessionId: 'target-session' } } });
  });

  it('returns the owning Voice client result for an admitted active Run without replacing its admission', async () => {
    const child: Operation = { ...operation, executionRun: { runId: 'voice-run', occurrenceId: 'voice-occurrence' } };
    const execute = createDaemonSessionAccountActionExecutor({
      serverId: 'home', serverHttpBaseUrl: 'https://home.example.test', token: 'daemon-token',
      createExecutor: () => createActionExecutor(createUnavailableActionTransportDeps()),
      getMachineClient: () => ({ hasConnectedClientRpcHandler: () => true,
        callConnectedClientRpc: async (method, raw, options) => {
          expect(method).toBe(voiceRunActionClientRpcMethod('voice-run'));
          const request = VoiceRunActionDispatchRequestV1Schema.parse(raw);
          expect(request.voiceRun).toEqual({ runId: 'voice-run', sessionId: 'bob-session',
            occurrenceId: 'voice-occurrence', turnId: operation.witness.turnId, actionRequestId: child.requestId });
          options.onIssued();
          // The owning UI has already validated then privacy-projected the Action output.
          return { ok: true, result: { v: 1, execution: { ok: true, result: { deliveredChannels: 1 } } } };
        },
      }),
    });
    const invocation = { caller: { kind: 'host' as const }, surface: 'voice' as const, authority: 'present_user' as const };
    expect(await execute(child, { sessionId: 'bob-session', isCurrent: async () => true, actionInvocation: invocation }))
      .toEqual({ ok: true, result: { deliveredChannels: 1 } });
    expect(await execute(child, { sessionId: 'bob-session', isCurrent: async () => false, actionInvocation: invocation }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable' });
  });
  it('uses the accepted steer as Action provenance under the admitted Session caller', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: ownedSessionRecord() } });
    const harness = createHarness();
    const witness = { ...operation.witness, sourceInputId: 'accepted-steer' };
    expect(await harness.execute({ ...operation, witness }, { sessionId: 'bob-session', isCurrent: async () => true }))
      .toMatchObject({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1 } });
    expect(harness.delivered).toEqual([expect.objectContaining({ context: expect.objectContaining({
      actionCaller: witness.agentStartCaller,
      sessionInputSource: {
        sourceSessionId: 'bob-session', sourceTurnId: witness.turnId, sourceInputId: 'accepted-steer', via: 'action',
      },
    }) })]);
  });

  it('projects native input admission into the real Action executor context and preserves its effect currentness', async () => {
    const refusalDiagnostics = vi.spyOn(logger, 'warnLocalFile');
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { session: ownedSessionRecord() } });
    const harness = createHarness();
    const admission = { admissionId: 'native-input', occurrenceId: 'realtime-occurrence', attemptId: 'attempt' };
    const nativeOperation: Operation = { ...operation, witness: { ...operation.witness,
      inputId: admission.admissionId, userMessageSeq: null, userMessageSeqs: [], nativeRealtimeAdmission: admission } };
    let live = true;
    expect(await harness.execute(nativeOperation, { sessionId: 'bob-session', isCurrent: async () => live }),
      JSON.stringify(refusalDiagnostics.mock.calls.filter(([message]) => message === '[Session Account Action] Refused')))
      .toMatchObject({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1 } });
    expect(harness.delivered).toEqual([expect.objectContaining({ context: expect.objectContaining({ nativeRealtimeInput: true }) })]);
    expect(await harness.execute({ ...nativeOperation, actionId: 'approval.request.decide',
      input: { artifactId: 'ordinary-approval', decision: 'approve' } }, { sessionId: 'bob-session', isCurrent: async () => live }))
      // ActionExecuteFailure carries the admitted Action's requestId (actionExecutionResult.ts schema).
      .toEqual({ ok: false, errorCode: 'present_user_required', error: 'present_user_required', requestId: 'request-1' });
    live = false;
    expect(await harness.isCallerCurrent()).toBe(false);
    expect(await harness.execute(nativeOperation, { sessionId: 'bob-session', isCurrent: async () => live }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(harness.delivered).toHaveLength(1);
  });
  it.each(['caller', 'authorization'] as const)('recovers a retryable %s Home read inside the accepted Action lifetime before delivering once', async phase => {
    if (phase === 'caller') {
      vi.useFakeTimers();
      onTestFinished(() => { vi.useRealTimers(); });
    }
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    let failures = 0;
    // Exceed the shared backoff's ordinary eight-attempt ceiling. The accepted
    // Action lifetime, rather than that unrelated default, owns this recovery.
    const failuresBeforeRecovery = phase === 'caller' ? 10 : 1;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (failures < failuresBeforeRecovery && (phase === 'caller' ? path.startsWith('/v2/sessions/') : path === '/v1/account/profile')) {
        failures++;
        throw Object.assign(new Error('Home read timed out'), { code: 'ECONNABORTED', isAxiosError: true });
      }
      if (path.startsWith('/v2/sessions/')) return { status: 200,
        data: { session: ownedSessionRecord() } };
      return { status: 200, data: AccountProfileResponseSchema.parse({ id: 'owner' }) };
    });
    const harness = createHarness(async () => {
      await fetchAccountProfile({ token: 'alice-daemon-token', signal: lifetime.signal });
      return undefined;
    });
    const pending = harness.execute(operation, { sessionId: 'bob-session', isCurrent: async () => true, signal: lifetime.signal });
    if (phase === 'caller') {
      await vi.advanceTimersByTimeAsync(0);
      expect(failures).toBe(1);
      expect(harness.delivered).toEqual([]);
      await vi.runAllTimersAsync();
    }
    expect(await pending)
      .toMatchObject({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1 } });
    expect(failures).toBe(failuresBeforeRecovery);
    expect(harness.delivered).toHaveLength(1);
  });

  it('ends Home read recovery when the accepted Action is cancelled without delivering an effect', async () => {
    const lifetime = new AbortController();
    vi.spyOn(axios, 'get').mockImplementation(async () => {
      lifetime.abort();
      throw Object.assign(new Error('Home read timed out'), { code: 'ECONNABORTED', isAxiosError: true });
    });
    const harness = createHarness();
    expect(await harness.execute(operation, { sessionId: 'bob-session', isCurrent: async () => true, signal: lifetime.signal }))
      .toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(harness.delivered).toEqual([]);
  });

  it('stops preparation recovery when runtime custody retires before the next Home read', async () => {
    let current = true;
    const reads = vi.spyOn(axios, 'get').mockImplementation(async () => {
      if (current) {
        current = false;
        throw new axios.AxiosError('Requester Home read timed out', 'ECONNABORTED');
      }
      return { status: 200, data: { session: ownedSessionRecord() } };
    });
    const harness = createHarness();
    expect(await harness.execute(operation, { sessionId: 'bob-session', isCurrent: async () => current,
      signal: new AbortController().signal }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'runtime_authority_unavailable' } });
    // A retired requester must not continue opening Account reads while the
    // accepted transport is still connected.
    expect(reads).toHaveBeenCalledTimes(1);
    expect(harness.delivered).toEqual([]);
  });

  it.each(['doc.comment.reply', 'doc.edit.propose', 'compact-proposal', 'compact-e2ee-proposal', 'compact-reviewed-proposal'] as const)(
    'admits %s through exact Session custody and rejects substituted child metadata', async scenario => {
    const compact = scenario.startsWith('compact-');
    const reviewed = scenario === 'compact-reviewed-proposal';
    const actionId = scenario === 'doc.comment.reply' ? scenario : 'doc.edit.propose';
    const serverId = 'alice-home';
    const serverHttpBaseUrl = 'https://alice-home.test';
    const credentials = { token: 'token', encryption: scenario === 'compact-e2ee-proposal'
      ? { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } : null };
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: credentials.encryption ? 'e2ee' : 'plain' });
    const crypto: SessionStoredContentCryptoContext = key.mode === 'plain' ? { mode: 'plain', ctx: null }
      : { mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' } };
    const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Clarify' }] };
    const target = { ref: { kind: 'doc' as const, artifactId: 'doc-1', serverId },
      revision: { headerVersion: 1, bodyVersion: 2 }, range: { start: 0, end: 3 }, quote: 'old' };
    const input = compact
      ? { localId: 'doc-proposal', discussionRef: { serverId: 'srv_home', discussionId: 'discussion-1' }, after: 'new' }
      : actionId === 'doc.comment.reply' ? { target, localId: 'doc-root', content }
      : { target, localId: 'doc-proposal', discussionRef: { serverId, discussionId: 'discussion-1' },
        baseRevision: target.revision, before: 'old', after: 'new', reason: 'Clarify' };
    const docOperation: Operation = { ...operation, actionId, input, witness: { ...operation.witness,
      ...(compact ? { discussionAddressing: { discussionId: 'discussion-1', messageId: 'root-1', throughSeq: 1,
        participantSessionId: 'bob-session' } } : {}) } };
    const summary = DiscussionSummaryV1Schema.parse({ id: 'discussion-1', ownerAccountId: 'owner', encryptionMode: key.mode,
      anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: key.dataEncryptionKey, creationLocalId: 'creation-1',
      titleContent: sealSessionStoredContent({ ...crypto, payload: { v: 1, title: 'Discussion' } }),
      latestMessage: { id: 'root-1', localId: 'root-1', seq: 1, authorAccountId: 'owner',
        accountActor: { v: 1, accountId: 'owner', profile: null }, producerV1: null, createdAt: 1 }, messageSeq: 1,
      lastReadSeq: 0, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
      capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true,
        sendToSession: true, manageAccess: true, leave: false } });
    const encodeArtifact = (value: unknown) => key.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, key.dataKey), 'base64');
    const artifact = { id: 'doc-1', header: encodeArtifact({ kind: 'markdown', title: 'Document' }), body: encodeArtifact({ body: 'old' }),
      headerVersion: 1, bodyVersion: 2, seq: 1, createdAt: 1, updatedAt: 1,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: key.mode,
      dataEncryptionKey: key.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : key.dataEncryptionKey };
    const artifactReads = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/artifacts/doc-1') return { status: 200, data: { publicAudience: 'none', ...artifact } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: key.mode, updatedAt: 1 } };
      if (path === '/v1/artifacts/doc-1/access/recipients') return { status: 200, data: {
        artifactId: artifact.id, ownerAccountId: 'owner', access: 'owner', encryptionMode: key.mode,
        dataEncryptionKey: key.dataEncryptionKey, callerDataEncryptionKey: key.dataEncryptionKey, recipients: [],
      } };
      if (path === '/v1/artifacts/doc-1/access/grants') return { status: 200, data: {
        artifactId: artifact.id, ownerAccountId: 'owner', access: 'owner', grants: [],
      } };
      if (path === '/v2/sessions/bob-session') return { status: 200,
        data: { session: ownedSessionRecord() } };
      throw new Error(`Unexpected Doc custody GET ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/artifacts/read') return artifactReadResponse(body, id => id === artifact.id ? artifact : null);
      throw new Error(`Unexpected Doc custody POST ${path}`);
    });
    const http = vi.spyOn(axios, 'request').mockImplementation(async request => {
      const path = new URL(String(request.url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200,
        data: { mode: key.mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path === '/v1/discussions/discussion-1') return { status: 200, data: { discussion: summary } };
      if (path === '/v1/discussions/discussion-1/messages') return { status: 200, data: {
        messages: [{ id: 'root-1', discussionId: summary.id, localId: 'root-1', seq: 1,
          authorAccountId: 'owner', accountActor: { v: 1, accountId: 'owner', profile: null }, producerV1: null,
          content: sealSessionStoredContent({ ...crypto, payload: { kind: 'doc_passage_comment', passage: target, content } }),
          replyTarget: { kind: 'doc_passage', doc: { ref: target.ref, revision: target.revision } },
          mentionedAccountIds: [], createdAt: 1 }], messageSeq: 1, hasMoreOlder: false,
      } };
      throw new Error(`Unexpected Doc custody HTTP ${path}`);
    });
    const publications: DiscussionAgentPublisherRequestV1[] = [];
    const denied: unknown[] = [];
    let stored: ApprovalRequest | undefined;
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('token'), serverId, serverHttpBaseUrl, token: 'token',
      credentials,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { sessions: { enabled: true, conversations: { enabled: true } }, sharing: { enabled: true, session: { enabled: true } } },
        capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } },
      }) }),
      postAgentDiscussionMessage: async (raw, witness) => {
        expect(witness).toEqual(docOperation.witness);
        publications.push(raw);
        const created = 'operation' in raw ? DiscussionAgentCreateRequestV1Schema.parse(raw) : null;
        const message = created ? created.request.firstMessage : DiscussionAgentPostRequestV1Schema.parse(raw).request;
        const stored = { id: 'posted-doc', discussionId: summary.id, localId: message.localId, seq: 2,
          authorAccountId: 'owner', accountActor: { v: 1 as const, accountId: 'owner', profile: null },
          producerV1: { v: 1 as const, kind: 'agent' as const, sessionId: 'bob-session' },
          content: message.content, mentionedAccountIds: message.mentionedAccountIds, replyTarget: message.replyTarget, createdAt: 1 };
        return created ? { v: 1, ok: true, value: { discussion: { ...summary, creationLocalId: created.request.creationLocalId,
          titleContent: created.request.titleContent }, firstMessage: stored } }
          : { v: 1, ok: true, value: { message: stored, messageSeq: 2 } };
      },
      createExecutor: (_depth, _current, publisher) => {
        const real = createActionExecutor({ ...createUnavailableActionTransportDeps(),
          artifactAction: createCliActionDeps({ credentials, token: credentials.token,
            serverId, serverHttpBaseUrl, sessionId: '', mode: 'plain', ctx: null }).artifactAction,
          // Approval Artifact persistence and Session notification are boundaries; admission and passage preparation stay real.
          approvalsCreate: async ({ request }) => { stored = request; return { artifactId: 'doc-proposal-review' }; },
          sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId }),
          ...createDiscussionActionDeps({ credentials,
          serverId, serverHttpBaseUrl, resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
            features: { sessions: { enabled: true, conversations: { enabled: true } }, sharing: { enabled: true, session: { enabled: true } } }, capabilities: {},
          }) }), ...(publisher ? { postAgentMessage: async (request, options) => {
            const substituted = 'operation' in request
              ? { ...request, request: { ...request.request, firstMessage: { ...request.request.firstMessage, localId: 'unapproved-child' } } }
              : { ...request, request: { ...request.request, localId: 'unapproved-child' } };
            denied.push(await publisher(substituted, options));
            const wrongTarget = 'operation' in request
              ? { ...request, request: { ...request.request, firstMessage: { ...request.request.firstMessage, replyTarget: undefined } } }
              : { ...request, request: { ...request.request, replyTarget: undefined } };
            denied.push(await publisher(wrongTarget, options));
            const wrongMarker = 'operation' in request
              ? { ...request, request: { ...request.request, firstMessage: { ...request.request.firstMessage, docEditProposal: true as const } } }
              : { ...request, request: { ...request.request, docEditProposal: undefined } };
            denied.push(await publisher(wrongMarker, options));
            return publisher(request, options);
          } } : {}) }) });
        return { prepare: real.prepare, execute: (id, args, context) => real.execute(id, args, { ...context,
          runtimeAccountId: 'owner', serverIdentityId: 'srv_home', defaultSessionMachineId: 'machine-1',
          actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: reviewed ? {} : { [actionId]: ['agent'] } }) }) };
      },
    });
    const result = await execute(docOperation, { sessionId: 'bob-session', isCurrent: async () => true });
    if (compact) {
      expect(result).toEqual(expect.objectContaining({ ok: true }));
      expect(http.mock.calls.filter(([request]) => new URL(String(request.url)).pathname.endsWith('/messages'))).toHaveLength(1);
      expect(artifactReads.mock.calls.filter(([url]) => String(url).endsWith('/v1/artifacts/doc-1'))).toHaveLength(1);
    }
    if (reviewed) {
      expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(stored?.actionArgs).toMatchObject({ target: { ...target, ref: { ...target.ref, serverId: 'srv_home' } },
        baseRevision: target.revision, before: 'old', after: 'new', reason: '' });
      expect(publications).toEqual([]);
      return;
    }
    expect(result)
      .toMatchObject({ ok: true, result: { message: { producerV1: { kind: 'agent', sessionId: 'bob-session' }, content: {
        kind: actionId === 'doc.comment.reply' ? 'doc_passage_comment' : 'doc_edit_proposal',
      } } } });
    expect(denied).toEqual(Array.from({ length: 3 }, () => ({ v: 1, ok: false, error: 'discussion_post_denied' })));
    expect(publications).toHaveLength(1);
  });
  it.each(['bob-session', 'other-session'] as const)('publishes a contributed Action’s approved Discussion only for the Session that called it (%s)', async sessionId => {
    const serverHttpBaseUrl = 'https://alice-home.test';
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (new URL(String(url)).pathname === '/v2/sessions/bob-session') return { status: 200, data: { session: ownedSessionRecord({}, 'token') } };
      throw new Error(`Unexpected contributed GET ${String(url)}`);
    });
    const contributed: Operation = { ...operation, actionId: 'action.invoke', toolCallId: 'propose-tool',
      input: { action: { pluginId: 'happier.design', localId: 'proposals/create' }, input: {} } };
    const publications: unknown[] = [];
    let published: unknown;
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('token'), serverId: 'alice-home', serverHttpBaseUrl, token: 'token',
      postAgentDiscussionMessage: async (request, witness) => {
        publications.push([request.toolCallId, witness]);
        return { v: 1, ok: false, error: 'discussion_not_found' };
      },
      createExecutor: (_depth, _current, publisher) => ({ prepare: async () => { throw new Error('This test prepares nothing'); }, execute: async id => {
        if (id === 'action.spec.get') return { ok: true, result: { actionSpec: ActionDefinitionV1Schema.parse({
          id: 'happier.design/actions/proposals/create', title: 'Propose a Design edit', description: null, safety: 'danger',
          executionPlacement: 'account', placements: [], slash: null, bindings: null, examples: null,
          surfaces: { agent: true, mcp: true, cli: true }, inputHints: null, inputSchema: { type: 'object' },
        }) } };
        published = await publisher?.(DiscussionAgentCreateRequestV1Schema.parse({ v: 1, operation: 'create', sessionId, toolCallId: 'nested-child',
          request: { creationLocalId: 'proposal', titleContent: { t: 'plain', v: { v: 1, title: 'Shorter label' } },
            firstMessage: { localId: 'proposal-message', content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Shorter label' }] } },
              mentionedAccountIds: [] } } }));
        return { ok: true, result: null };
      } }),
    });
    const result = await execute(contributed, { sessionId: 'bob-session', isCurrent: async () => true });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (sessionId === 'bob-session') {
      expect(published).toEqual({ v: 1, ok: false, error: 'discussion_not_found' });
      expect(publications).toEqual([['propose-tool', contributed.witness]]);
    } else {
      expect(published).toEqual({ v: 1, ok: false, error: 'discussion_post_denied' });
      expect(publications).toEqual([]);
    }
  });
  it.each([['alice-machine', true], ['another-machine', false]] as const)('lets a contributed Action read the repository of the Session folder only on its own Machine (%s)', async (machineId, readable) => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: ownedSessionRecord({}, 'token') } });
    const contexts: Array<Parameters<ReturnType<typeof createActionExecutor>['execute']>[2]> = [];
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('token'), serverId: 'alice-home', serverHttpBaseUrl: 'https://alice-home.test', token: 'token', machineId,
      createExecutor: () => ({ prepare: async () => { throw new Error('This test prepares nothing'); }, execute: async (id, _input, context) => {
        if (id === 'action.spec.get') return { ok: true, result: { actionSpec: ActionDefinitionV1Schema.parse({
          id: 'acme.hosting/actions/pulls', title: 'Pull requests', description: null, safety: 'safe',
          executionPlacement: 'account', placements: [], slash: null, bindings: null, examples: null,
          surfaces: { agent: true, mcp: true, cli: true }, inputHints: null, inputSchema: { type: 'object' },
        }) } };
        contexts.push(context);
        return { ok: true, result: null };
      } }),
    });
    expect(await execute({ ...operation, actionId: 'action.invoke', input: { action: { pluginId: 'acme.hosting', localId: 'pulls' }, input: {} } },
      { sessionId: 'bob-session', isCurrent: async () => true })).toMatchObject({ ok: true });
    expect(contexts.map(context => typeof context?.readSessionRepository)).toEqual([readable ? 'function' : 'undefined']);
  });
  it('retains the host-bound external Agent principal through credentialed comment reads', async () => {
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'comment-owner' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(63));
    await updateMachineRegistration(registration => ({
      ...registration,
      machineId: 'comment-machine',
    }));
    vi.spyOn(installationStore, 'readOrCreateInstallationIdentity').mockResolvedValue({ version: 1,
      installationId: 'comment-installation', createdAt: 1, publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'),
      privateKey: Buffer.from(keys.secretKey).toString('base64url') });
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'comment-1', accountId: 'comment-owner',
      workspace: { machineId: 'comment-machine', path: '/workspace' }, sessionId: 'bob-session',
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Retained finding',
      bodyVersion: 1, edits: [], author: { kind: 'user', userId: 'comment-owner' }, state: 'open', flags: {},
      dispositions: {}, threadId: 'comment-1', transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 });
    const split = splitReviewCommentV1(comment);
    const stored = { v: 1, structural: split.structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({
      ...split, mode: 'plain' }) };
    const principal = { actor: { kind: 'agent' as const, agentId: 'acme.external/agent', sessionId: 'bob-session' } };
    const reads: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v2/sessions/bob-session') return { status: 200, data: { session: ownedSessionRecord() } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v1/reviews/comments/comment-1') {
        const header = ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(Buffer.from(String(config?.headers?.[REVIEW_COMMENT_PRINCIPAL_HEADER_V1]), 'base64url').toString()));
        expect(header.actor).toEqual(principal.actor);
        const proof = header.proof!;
        const { signatureBase64Url, ...unsignedProof } = proof;
        expect(verifyMachineInstallationStatement(createReviewCommentPrincipalSigningInputV1({ actor: header.actor, proof: unsignedProof }),
          signatureBase64Url, deriveMachineInstallationMlDsa65PublicKey(keys.secretKey))).toBe(true);
        reads.push(path); return { status: 200, data: { comment: stored } };
      }
      throw new Error(`Unexpected comment read ${path}`);
    });
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission(token), serverId: 'comment-home', serverHttpBaseUrl: 'https://comment-home.test', token,
      createExecutor: () => createActionExecutor(createCliActionDeps({ token, credentials, sessionId: '', mode: 'plain', ctx: null })) });
    const request = { ...operation, actionId: 'reviews.comments.get' as const, input: { commentId: comment.id }, reviewCommentPrincipal: principal };
    await expect(runWithServerHttpBaseUrl('https://comment-home.test', () => execute(request,
      { sessionId: 'bob-session', isCurrent: async () => true }))).resolves.toEqual({ ok: true, result: { comment } });
    expect(reads).toEqual(['/v1/reviews/comments/comment-1']);
    await expect(execute({ ...request, reviewCommentPrincipal: { actor: { ...principal.actor, sessionId: 'foreign-session' } } },
      { sessionId: 'bob-session', isCurrent: async () => true })).resolves.toMatchObject({ ok: false, errorCode: 'review_comment_permission_denied' });
    expect(reads).toHaveLength(1);
  });
  it.each(['installed-machine', undefined])('binds start refusal diagnostics to the installed Machine (%s)', async machineId => {
    const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('diagnostic-token'),
      serverId: 'diagnostic-home', serverHttpBaseUrl: 'https://diagnostic-home.test', token: 'diagnostic-token',
      ...(machineId ? { machineId } : {}),
      initialStartDiagnostic: { phase: 'requester_runtime', refusalReason: 'requester_runtime_unavailable' },
      createExecutor: () => { throw new Error('Retired authority must not construct an executor'); },
    });
    await expect(execute({ ...operation, actionId: 'session.spawn_new',
      requestId: '70cc64d3-0386-4914-b7d8-713b7879e99f' },
    { sessionId: 'bob-session', isCurrent: async () => false })).resolves.toMatchObject({ ok: false });
    const phases = log.mock.calls.filter(([message]) => message === '[external-action-phase]');
    if (machineId) expect(phases).toEqual([
      ['[external-action-phase]', expect.objectContaining({ machineId, phase: 'requester_runtime' })],
    ]);
    else expect(phases).toEqual([]);
  });

  it.each([
    { host: 'the person\'s own computer', hostParams: {}, returns: true },
    { host: 'a lent computer', hostParams: { anotherAccountSession: true }, returns: true },
    { host: 'a lent computer of an encrypted Account', hostParams: { anotherAccountSession: true }, publicKeyOnly: true, returns: false },
    { host: 'a lent computer whose Session process has no sign-in', hostParams: { anotherAccountSession: true, sessionHostWithoutSignIn: true }, returns: false },
  ])('lets a Run bring back the result of the Session it starts from $host: $returns', async ({ hostParams, publicKeyOnly, returns }) => {
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'person' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, ...(publicKeyOnly ? { accountXWingPublicKey: new Uint8Array(1216).fill(3) } : {}) };
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: ownedSessionRecord({}, token) } });
    const runId = `starts-a-session-${randomUUID()}`;
    const startedBy = { serverId: 'alice-home', accountId: 'person', machineId: 'alice-machine', installationId: 'installation' };
    await retainExecutionRunState({ runId, callId: 'call', sidechainId: 'side', sessionId: 'bob-session', depth: 0, intent: 'delegate',
      backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Start a Session', permissionMode: 'yolo',
      retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
      requesterWorkAttributionV1: startedBy, admittedAccountId: 'person' }, undefined, startedBy);
    const contexts: Array<Parameters<ReturnType<typeof createActionExecutor>['execute']>[2]> = [];
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission(token), ...hostParams, credentials, token,
      serverId: 'alice-home', serverHttpBaseUrl: 'https://alice-home.test', machineId: 'alice-machine',
      prepareExternalActionAuthorization: async () => null,
      // What the start is prepared with decides who gets its result. Nothing is started here.
      createExecutor: () => ({
        prepare: async (_id, _input, context) => {
          contexts.push(context);
          return { kind: 'settled' as const, result: { ok: false as const, errorCode: 'cancelled', error: 'cancelled' } };
        },
        execute: async (_id, _input, context) => { contexts.push(context); return { ok: false as const, errorCode: 'cancelled', error: 'cancelled' }; },
      }) });
    const result = await execute({ ...operation, actionId: 'session.spawn_new', executionRun: { runId, occurrenceId: 'occurrence' }, input: {
      directory: { kind: 'path', path: '/home/happier' }, executionTarget: { serverId: 'alice-home', machineId: 'other-machine' } } },
    { sessionId: 'bob-session', isCurrent: async () => true });
    expect(contexts, JSON.stringify(result)).not.toEqual([]);
    expect(contexts.map(context => context?.sessionStartRunNamespace !== undefined)).toEqual(contexts.map(() => returns));
  });

  it.each(['session.spawn_new', 'template.instantiate'] as const)(
    'admits inherited %s authoring to original Home proof preparation', async actionId => {
    const serverHttpBaseUrl = 'https://inherited-spawn.test';
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(31));
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { session: ownedSessionRecord() } });
    // Home HTTP is the boundary. Keep the real authored-input producer and
    // installation proof; a refused Home must remain an authority refusal.
    let produced: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse> | undefined;
    vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
      produced = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      return { status: 401, data: { error: 'invalid_token' } };
    });
    const creation = { creationKey: 'inherited-child', directory: { kind: 'path', path: '/tmp' } };
    const input = actionId === 'session.spawn_new'
      ? { ...creation, organizationPlacement: { sectionId: 'selected-child', tagIds: [] },
        initialInput: { text: 'Reply READY, then idle.' } }
      : { source: { kind: 'artifact', serverId: 'inherited-home', artifactId: '84a6bc9c-0418-44f6-a593-8a751bde13e0' },
        expectedVersion: '1.0.0', creation };
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission(token), serverId: 'inherited-home',
      serverHttpBaseUrl, token, machineId: 'machine',
      prepareExternalActionAuthorization: async ({ operation: action, sessionActionOrigin }) => {
        const selected = resolveActionExecutionPlacementForInput(getActionSpec(action.actionId), action.input, sessionActionOrigin.caller, action.surface ?? 'agent') === 'machine'
          ? resolveExternalActionMachineTarget({ actionId: action.actionId, rawInput: action.input, fallbackMachineId: 'machine' })
          : { kind: 'ready' as const, machineId: 'machine' };
        if (selected.kind === 'rejected') return null;
        const target = { kind: 'machine' as const, machineId: selected.machineId };
        const authorization = await prepareExternalActionRequesterAccountAuthorization({ ...action,
          target, machineId: selected.machineId, sourceMachineId: 'machine', accountId: 'owner',
          accountEncryptionMode: 'plain', tokenEpochHint: 0, token, serverId: 'inherited-home',
          serverIdentityId: 'srv_inherited', serverHttpBaseUrl, installationId: 'installation',
          privateKey: keys.secretKey, sessionActionOrigin });
        return authorization ? { authorization, target } : null;
      },
      createExecutor: () => createActionExecutor(createCliActionDeps({ token, sessionId: '', mode: 'plain', ctx: null })),
    });
    expect(await execute({ ...operation, actionId, input },
      { sessionId: 'bob-session', isCurrent: async () => true }))
      .toMatchObject({ ok: false, errorCode: 'action_forbidden', details: { reason: 'external_authorization_refused',
        phase: 'session.authorization.preparation', requiredFact: 'session_authorization_preparation', remedy: expect.any(String) } });
    expect(produced?.envelope).toMatchObject({ v: 1, input });
  });

  /** One agent start routed to another Machine through this daemon's signed-root forwarding. */
  async function startAgentWorkOnAnotherMachine(machineReach: Readonly<Record<string, unknown>>,
    actionId: Operation['actionId'], input: Operation['input'],
    startDeps: Partial<Parameters<typeof createActionExecutor>[0]> = {}) {
    const caller = { kind: 'session' as const, sessionId: 'bob-session', starterDepth: 1, turnDepth: 2 };
    const target = { id: 'other-machine', kind: 'persistent', active: true, activeAt: Date.now(), revokedAt: null, replacedByMachineId: null,
      managedMachineRef: null, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
      storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER };
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: ownedSessionRecord() } });
    vi.spyOn(axios, 'post').mockImplementation(async url => {
      if (new URL(String(url)).pathname !== '/v1/machines/read-batch') throw new Error(`Unexpected Home write ${String(url)}`);
      return { status: 200, data: { results: [target.id, 'alice-machine'].map(id => ({ machineId: id, status: 'found', machine: { ...target, id } })) } };
    });
    // The Home mint is the boundary: once signed, this daemon forwards the root
    // to the target Machine without running Agent-start admission locally.
    const mints: unknown[] = [];
    const signedInputs: unknown[] = [];
    const admittedBirths: unknown[] = [];
    const executor = createActionExecutor({
      ...createCliActionDeps({ token: 'alice-daemon-token', sessionId: '', mode: 'plain', ctx: null }),
      // Managed Session defaults are a Home read; this start authors its Machine target.
      prepareSessionSpawnNewInput: undefined,
      // The target Machine's directory preparation RPC is a network boundary.
      sessionSpawnNewDirectoryApprovalPreflight: async () => ({ type: 'not_required' as const }),
      // The target Machine's review-engine inventory is a Machine RPC boundary.
      reviewEnginesList: async () => ({ items: [{ value: 'agent:happier.agent.codex/codex', label: 'Codex' }] }),
      // The caller Session's Home reads (status, metadata, settings, inventory) are boundaries.
      sessionStatusGet: async () => ({ session: { machineId: 'alice-machine' } }),
      resolveAgentStartContext: async () => ({ caller, baseline: { machineId: 'alice-machine', directory: '/repo' },
        ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'yolo' }),
      ...startDeps,
    });
    // Home owns the Machine reach rule; the Session host reads it and carries it with the work.
    const withPolicy = (context?: Parameters<typeof executor.execute>[2]) => ({ ...context,
      machineDriveReach: MachineReachV1Schema.parse(machineReach) });
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('alice-daemon-token'),
      serverId: 'alice-home', serverHttpBaseUrl: 'https://alice-home.test', token: 'alice-daemon-token', machineId: 'alice-machine',
      prepareExternalActionAuthorization: async ({ operation: signed, sessionActionOrigin, admittedSessionBirth }) => {
        mints.push(sessionActionOrigin);
        signedInputs.push(signed.input);
        admittedBirths.push(admittedSessionBirth);
        return null;
      },
      createExecutor: () => ({ ...executor,
        prepare: (actionId, input, context, options) => executor.prepare(actionId, input, withPolicy(context), options),
        execute: (actionId, input, context) => executor.execute(actionId, input, withPolicy(context)) }),
    });
    const result = await execute({ ...operation, actionId, input }, { sessionId: 'bob-session', isCurrent: async () => true });
    return { result, mints, signedInputs, admittedBirths };
  }

  it('passes the admitted Preset Crew birth privately to another Machine without disclosing the roster in the signed origin', async () => {
    const crewId = 'delivery-crew';
    const presetId = 'delivery-preset';
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const targetKey = buildBackendTargetKeyV2(target);
    const crew = CrewArtifactV1Schema.parse({ name: 'Delivery Crew',
      lead: { rowId: 'lead-stable', label: 'Lead', as: 'session', job: 'Lead', instructions: 'Private lead instructions',
        setup: { kind: 'custom', setup: { preferredAgentTargetKey: targetKey } } },
      members: [{ rowId: 'review-stable', label: 'Reviewer', as: 'subagent', job: 'Review' }],
    });
    const revision = { headerVersion: 4, bodyVersion: 7 };
    const outcome = await startAgentWorkOnAnotherMachine({ kind: 'any' }, 'session.spawn_new', {
      directory: { kind: 'path', path: '/home/happier' }, initialInput: { text: 'Start delivery' },
      executionTarget: { serverId: 'alice-home', machineId: 'other-machine' }, profileId: presetId,
    }, {
      profileActionExecute: async request => {
        expect(request).toEqual({ actionId: 'launch_profiles.read', input: { id: presetId }, forSessionStart: true });
        const profile = { v: SESSION_PRESET_BODY_VERSION, id: presetId, name: 'Delivery', createdAt: 1, updatedAt: 1,
          startsAs: { kind: 'crew', crewId } };
        return { ok: true, result: { status: 'present', profile,
          location: { kind: 'artifact', artifactId: presetId, access: 'view', ...revision } } };
      },
      artifactAction: async ({ input }) => {
        expect(input).toEqual({ artifactId: crewId });
        return { artifact: { artifactId: crewId, ownerAccountId: 'owner', access: 'view', publicAudience: 'none',
          header: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew), revision, seq: 1, createdAt: 1, updatedAt: 1 } };
      },
      readSessionStartAgentRouting: key => key === targetKey ? { target, key: targetKey } : undefined,
    });
    expectDecidedBeforeSigning(outcome, true);
    expect(outcome.admittedBirths).toEqual([expect.objectContaining({ admittedSessionRolesV1: expect.objectContaining({
      startedCrewRow: { rowId: 'lead-stable', title: expect.any(String), job: 'Lead', instructions: 'Private lead instructions' },
      crew: { source: { kind: 'crew', crewId, crewName: crew.name, revision }, rows: crew.members },
    }) })]);
    expect(JSON.stringify(outcome.mints)).not.toContain('Private lead instructions');
  });

  function expectDecidedBeforeSigning(outcome: Awaited<ReturnType<typeof startAgentWorkOnAnotherMachine>>, minted: boolean) {
    if (minted) {
      // This fixture's Home refuses the mint; the receiving host would consume the stamp instead of deciding again.
      expect(outcome.result).toMatchObject({ ok: false, errorCode: 'action_forbidden', details: { reason: 'external_authorization_refused' } });
      expect(outcome.mints).toEqual([expect.objectContaining({ agentStartAdmission: expect.objectContaining({ workDepth: 3 }) })]);
    } else {
      // The typed refusal passes through each start's own failure projection unchanged.
      expect(outcome.result).toMatchObject({ ok: false, errorCode: 'machine_reach_denied', error: 'machine_reach_denied' });
      expect(JSON.stringify(outcome.result)).toContain('"machineId":"other-machine"');
      expect(outcome.mints).toEqual([]);
    }
  }

  it.each([
    { machineReach: { kind: 'own_machine' }, minted: false },
    { machineReach: { kind: 'machines', machineIds: ['alice-machine'] }, minted: false },
    { machineReach: { kind: 'any' }, minted: true },
  ] as const)('decides $machineReach.kind reach for a Session start on another Machine before Home signs its root', async ({ machineReach, minted }) => {
    expectDecidedBeforeSigning(await startAgentWorkOnAnotherMachine(machineReach, 'session.spawn_new', {
      directory: { kind: 'path', path: '/home/happier' }, initialInput: { text: 'say hi' },
      executionTarget: { serverId: 'alice-home', machineId: 'other-machine' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    }), minted);
  });

  const otherMachine = { serverId: 'alice-home', machineId: 'other-machine' };
  it.each([
    { sessionPlacement: { kind: 'machine', target: otherMachine }, machineReach: { kind: 'own_machine' }, minted: false },
    { sessionPlacement: { kind: 'machine', target: otherMachine }, machineReach: { kind: 'any' }, minted: true },
  ] as const)('routes a Session start whose placement alone names another Machine under $machineReach.kind reach', async ({ sessionPlacement, machineReach, minted }) => {
    expectDecidedBeforeSigning(await startAgentWorkOnAnotherMachine(machineReach, 'session.spawn_new', {
      directory: { kind: 'path', path: '/home/happier' }, initialInput: { text: 'say hi' }, sessionPlacement,
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    }, {
      // The Account's saved defaults are a Home read. It answers with the placement's Machine as the target.
      prepareSessionSpawnNewInput: async input => ({ input: { ...input, executionTarget: otherMachine },
        defaults: { context: buildManagedSessionDefaultsContext({}), authoredChoices: {} } }),
    }), minted);
  });

  const savedPlace = (machineId: string) => ({ placement: { fixed: { serverId: 'alice-home', machineId }, directory: '/saved' } });
  const savedAgentKey = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } });
  const savedDocuments = (machineId: string): Parameters<typeof startAgentWorkOnAnotherMachine>[3] => ({
    profileActionExecute: async () => ({ ok: true, result: { status: 'present',
      profile: { v: SESSION_PRESET_BODY_VERSION, id: 'saved', name: 'Saved', createdAt: 1, updatedAt: 1,
        preferredAgentTargetKey: savedAgentKey, ...savedPlace(machineId) },
      location: { kind: 'artifact', artifactId: 'saved', access: 'view', headerVersion: 1, bodyVersion: 1 } } }),
    artifactAction: async () => {
      const crew = CrewArtifactV1Schema.parse({ name: 'Saved Crew', members: [], lead: { rowId: 'lead', label: 'Lead', as: 'session',
        job: 'Lead', setup: { kind: 'custom', setup: { preferredAgentTargetKey: savedAgentKey, ...savedPlace(machineId) } } } });
      return { artifact: { artifactId: 'saved', ownerAccountId: 'owner', access: 'view', publicAudience: 'none',
        header: buildCrewArtifactHeaderV1(crew), body: JSON.stringify(crew), revision: { headerVersion: 1, bodyVersion: 1 },
        seq: 1, createdAt: 1, updatedAt: 1 } };
    },
    readSessionStartAgentRouting: key => key === savedAgentKey
      ? { target: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, key: savedAgentKey } : undefined,
  });
  describe.each([{ profileId: 'saved' }, { crewId: 'saved' }])('a Session start whose saved document names its computer (%o)', document => {
    it.each([{ kind: 'own_machine' }, { kind: 'any' }] as const)('is decided and signed for that computer under $kind reach', async machineReach => {
      const outcome = await startAgentWorkOnAnotherMachine(machineReach, 'session.spawn_new',
        { ...document, initialInput: { text: 'say hi' } }, savedDocuments('other-machine'));
      expectDecidedBeforeSigning(outcome, machineReach.kind === 'any');
      if (machineReach.kind === 'any') expect(outcome.signedInputs).toEqual([expect.objectContaining({
        executionTarget: otherMachine, directory: { kind: 'path', path: '/saved' } })]);
    });

    it('signs the admission for this computer before its directory can be prepared', async () => {
      const input = { ...document, initialInput: { text: 'say hi' } };
      const outcome = await startAgentWorkOnAnotherMachine({ kind: 'own_machine' }, 'session.spawn_new', input, {
        ...savedDocuments('alice-machine'),
        sessionSpawnNewDirectoryApprovalPreflight: async () => { throw new Error('Directory preparation requires the signed start'); },
      });
      expectDecidedBeforeSigning(outcome, true);
      expect(outcome.signedInputs).toEqual([expect.objectContaining({
        executionTarget: { serverId: 'alice-home', machineId: 'alice-machine' },
        directory: { kind: 'path', path: '/saved' },
      })]);
    });
  });

  it('starts a Run from such a Preset on the Session\'s own computer', async () => {
    // A Run works beside its Session. A Preset's computer is for the Sessions it starts.
    const input = { sessionId: 'bob-session', intent: 'delegate', presetId: 'saved', instructions: 'Task', permissionMode: 'default',
      runClass: 'bounded', ioMode: 'request_response', retentionPolicy: 'ephemeral' };
    const outcome = await startAgentWorkOnAnotherMachine({ kind: 'own_machine' }, 'execution.run.start', input, savedDocuments('other-machine'));
    expect(outcome.result).toMatchObject({ ok: false, errorCode: 'action_forbidden', details: { reason: 'external_authorization_refused' } });
    expect(outcome.signedInputs).toEqual([input]);
  });

  it.each([{ kind: 'own_machine' }, { kind: 'any' }] as const)('decides $kind reach for an Agent drive routed to another Machine before Home signs its root', async machineReach => {
    // A Machine-placed drive (not a start) whose declared selector names another Machine.
    const outcome = await startAgentWorkOnAnotherMachine(machineReach, 'machines.terminal.open',
      { serverId: 'alice-home', machineId: 'other-machine', terminalKey: 'agent-terminal' });
    if (machineReach.kind === 'any') {
      // The receiver consumes the source decision for a root forwarded from its source Machine.
      expect(outcome.result).toMatchObject({ ok: false, errorCode: 'action_forbidden', details: { reason: 'external_authorization_refused' } });
      expect(outcome.mints).toHaveLength(1);
    } else expectDecidedBeforeSigning(outcome, false);
  });

  it('keeps a composed Review routed to another Machine on the source with a typed refusal', async () => {
    // A composed Review admits each leaf at materialization, so the source holds no start stamp to sign.
    const outcome = await startAgentWorkOnAnotherMachine({ kind: 'any' }, 'review.start', { target: { kind: 'detached' },
      instructions: 'Review', machineId: 'other-machine',
      reviewers: [{ kind: 'engine', engineId: 'agent:codex' }, { kind: 'engine', engineId: 'agent:codex' }] });
    expect(outcome.result).toMatchObject({ ok: false, errorCode: 'target_unavailable',
      details: { code: 'target_unavailable', reason: 'agent_start_context_unavailable' } });
    expect(outcome.mints).toEqual([]);
  });

  const detachedRun = { sessionId: null, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    instructions: 'Task', permissionMode: 'default', runClass: 'bounded', ioMode: 'request_response', retentionPolicy: 'ephemeral' };
  it.each([
    // Forwarded as an exact Machine RPC.
    { actionId: 'execution.run.start', input: { ...detachedRun, machineId: 'other-machine' } },
    // No Action RPC: relayed through Home as the original signed envelope. A detached
    // Review is placed on its routed Machine, not on the caller's Session.
    { actionId: 'review.start', input: { target: { kind: 'detached' }, instructions: 'Review',
      reviewers: [{ kind: 'engine', engineId: 'agent:codex' }], machineId: 'other-machine' } },
  ] as const)('decides reach for $actionId routed to another Machine before Home signs its root', async ({ actionId, input }) => {
    expectDecidedBeforeSigning(await startAgentWorkOnAnotherMachine({ kind: 'own_machine' }, actionId, input), false);
    vi.restoreAllMocks();
    expectDecidedBeforeSigning(await startAgentWorkOnAnotherMachine({ kind: 'any' }, actionId, input), true);
  });


  it.each([
    { surface: 'agent', selection: { kind: 'named', name: 'qa-one' }, expected: 'RPC_FORBIDDEN' },
    { surface: 'mcp', selection: { kind: 'named', name: 'qa-one' }, expected: 'RPC_FORBIDDEN' },
    { surface: 'agent', selection: { kind: 'native', source: { kind: 'native', tool: 'make', file: 'Makefile', target: 'qa-one' } }, expected: 'primary_only' },
    { surface: 'mcp', selection: { kind: 'native', source: { kind: 'native', tool: 'make', file: 'Makefile', target: 'qa-one' } }, expected: 'primary_only' },
  ] as const)('asks Home, not an open App, for a $selection.kind Script on another computer through $surface', async ({ surface, selection, expected }) => {
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'alice' })).toString('base64url')}.signature`;
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: ownedSessionRecord({}, token) } });
    const input = {
      workspace: { serverId: 'alice-home', machineId: 'alice-machine', workspaceId: 'source', rootPath: '/source' },
      selection,
      choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'shared-worker' } },
    };
    const prepareExternalActionAuthorization = vi.fn(async () => ({
      ok: false as const, errorCode: 'RPC_FORBIDDEN', error: 'RPC_FORBIDDEN',
    }));
    const deliveries: unknown[] = [];
    const execute = createDaemonSessionAccountActionExecutor({
      ...plainSessionAdmission(token),
      serverId: 'alice-home', serverHttpBaseUrl: 'https://alice-home.test', token,
      machineId: 'alice-machine', prepareExternalActionAuthorization,
      createExecutor: () => createActionExecutor({
        clientActionExecute: createClientActionReverseDispatcher(() => ({
          hasConnectedClientRpcHandler: method => method === RPC_METHODS.UI_ACTION_EXECUTE,
          callConnectedClientRpc: async (method, request, options) => {
            deliveries.push({ method, request, principalAccountId: options.principalAccountId });
            options.onIssued();
            return { ok: true, result: { v: 1, execution: { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' } } };
          },
        })),
      }),
    });
    expect(await execute({ ...operation, actionId: 'projects.script.run', input, surface },
      { sessionId: 'bob-session', isCurrent: async () => true }))
      .toMatchObject({ ok: false, errorCode: expected });
    expect(deliveries).toEqual([]);
    if (selection.kind === 'native') {
      expect(prepareExternalActionAuthorization).not.toHaveBeenCalled();
      return;
    }
    // Home answers whether this person may use that computer; its refusal reaches the Agent and nothing runs.
    expect(prepareExternalActionAuthorization).toHaveBeenCalledOnce();
    expect(prepareExternalActionAuthorization.mock.calls).toMatchObject([[{ operation: { actionId: 'projects.script.run', input } }]]);
  });

  it.each([
    { label: 'legacy fields', input: { machine: 'machine', directory: '/home/happier', model: 'claude-haiku-4-5',
      instructions: 'Reply with exactly the reading check result.', manager: true } },
    { label: 'malformed inherited choice', input: { directory: { kind: 'path', path: '/tmp' }, agentTarget: null } },
    { label: 'unknown field', input: { directory: { kind: 'path', path: '/tmp' }, unknown: true } },
    { label: 'invalid directory discriminator', input: { directory: { kind: 'local', path: '/private/submitted-path' } } },
  ])('reports malformed Session spawn input before attempting external authorization: $label', async ({ input: invalidInput }) => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { session: ownedSessionRecord() } });
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('alice-daemon-token'), serverId: 'alice-home',
      serverHttpBaseUrl: 'https://alice-home.test', token: 'alice-daemon-token', machineId: 'machine',
      prepareExternalActionAuthorization: async ({ operation: action }) => {
        const selected = resolveExternalActionMachineTarget({ actionId: action.actionId,
          rawInput: action.input, fallbackMachineId: 'machine' });
        if (selected.kind === 'rejected') return null;
        throw new Error('Malformed spawn reached external authority preparation');
      },
      createExecutor: () => createActionExecutor(createCliActionDeps({ token: 'alice-daemon-token', sessionId: '', mode: 'plain', ctx: null })),
    });
    const spawn: Operation = { ...operation, actionId: 'session.spawn_new', input: invalidInput };
    const failure = ActionExecuteFailureSchema.parse(await execute(spawn, { sessionId: 'bob-session', isCurrent: async () => true }));
    expect(failure).toMatchObject({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters',
      details: { issues: expect.arrayContaining([expect.objectContaining({ code: expect.any(String), path: expect.any(Array) })]) } });
    if (invalidInput.directory && typeof invalidInput.directory === 'object' && invalidInput.directory.kind === 'local') {
      expect(failure.details).toMatchObject({ issues: [{ code: 'invalid_union', path: ['directory', 'kind'], acceptedValues: ['path', 'managed', 'devcontainerWorkspace'] }] });
    }
    expect(JSON.stringify(failure)).not.toContain('/private/submitted-path');
    expect(await execute(spawn, { sessionId: 'bob-session', isCurrent: async () => false }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'runtime_authority_unavailable' } });
  });

  it('stores an approvable daemon-evaluated plugin install requested by an Agent without applying during preview', async () => {
    const sessionId = `c${'b'.repeat(24)}`;
    const serverHttpBaseUrl = 'https://plugin-home.test';
    const homeId = 'srv_plugin-home';
    const source = { machineId: 'plugin-machine', installationId: 'plugin-installation' };
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(27));
    const pluginPath = `${process.cwd()}/../../packages/embed/dev/leads-fixture`;
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'plugin-owner', tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`, encryption: null };
    const settings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1, actions: {
      'plugins.install': { approvalRequiredSurfaces: ['agent'] },
    } } });
    setActiveAccountSettingsSnapshot({ source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
    const installInput = {
      path: pluginPath, machineId: source.machineId, dev: true,
    };
    const rawSessionFields = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain',
      storedContentMode: 'plain', metadata: createTestMetadata({ machineId: source.machineId, permissionMode: 'default' }), agentState: null });
    const rawSession = { ...createSessionRecordFixture({ id: sessionId, share: null, active: true,
      encryptionMode: 'plain', metadata: JSON.stringify({ machineId: source.machineId, permissionMode: 'default' }),
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } }),
      metadataLayoutVersion: rawSessionFields.metadataLayoutVersion, metadata: rawSessionFields.sharedMetadata.ciphertext,
      ownerMetadata: rawSessionFields.ownerMetadata };
    const rows = new Map<string, Readonly<{ id: string }> & Record<string, unknown>>();
    const resultPublications = new Set<string>();
    vi.spyOn(axios, 'request').mockImplementation(async request => {
      const path = new URL(String(request.url)).pathname;
      if (request.method === 'GET' && path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      throw new Error(`Unexpected plugin approval request path ${path}`);
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: settings }, version: 1 } };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: rawSession } };
      if (path.startsWith(`/v2/sessions/${sessionId}/messages/by-local-id/`)) throw missingTranscriptMessage();
      if (path.startsWith('/v1/artifacts/')) return { status: rows.has(path.split('/').at(-1)!) ? 200 : 404,
        data: rows.get(path.split('/').at(-1)!) };
      throw new Error(`Unexpected plugin approval GET path ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected HTTP object body');
      const path = new URL(String(url)).pathname;
      if (path === `/v2/sessions/${sessionId}/pending`) return acceptApprovalResult(body, resultPublications);
      if (path === '/v1/artifacts') {
        const id = String(Reflect.get(body, 'id'));
        rows.set(id, { ...body, id, ownerAccountId: 'plugin-owner', access: 'owner', encryptionMode: 'plain',
          publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: rows.get(id) };
      }
      if (path === '/v1/artifacts/read') return artifactReadResponse(body, id => rows.get(id) ?? null);
      if (path.startsWith('/v1/artifacts/')) {
        const id = path.split('/').at(-1)!;
        const row = rows.get(id);
        if (!row) return { status: 404, data: null };
        const headerVersion = Number(row.headerVersion) + 1;
        const bodyVersion = Number(row.bodyVersion) + 1;
        rows.set(id, { ...row, header: Reflect.get(body, 'header'), body: Reflect.get(body, 'body'),
          headerVersion, bodyVersion, updatedAt: Number(row.updatedAt) + 1 });
        return { status: 200, data: { success: true, headerVersion, bodyVersion } };
      }
      throw new Error(`Unexpected plugin approval POST path ${path}`);
    });
    const apply = vi.fn(async () => ({ kind: 'committed' as const, pluginId: 'happier.leads.fixture',
      desiredGeneration: 'generation-1', appliedGeneration: 'generation-1', pendingSurfaces: [] }));
    const pluginChangeService = createDaemonPluginChangeService({
      prepare: async () => ({
        pluginId: 'happier.leads.fixture', requiresReview: false,
        review: createPluginInstallationReviewFixture({ pluginId: 'happier.leads.fixture', displayName: 'Leads Fixture',
          source: { kind: 'path', locator: pluginPath },
          updateChannel: { kind: 'path', locator: pluginPath, development: true } }),
        apply, cleanup: async () => undefined,
      }),
      createPendingChangeId: () => 'pending-agent-install',
    });
    let daemonExecutor!: ReturnType<typeof createCliActionExecutorFromCredentials>;
    const prepareExternalActionAuthorization = vi.fn(async () => null);
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission(credentials.token), serverId: configuration.activeServerId,
      serverHttpBaseUrl, token: credentials.token, credentials, machineId: source.machineId,
      prepareExternalActionAuthorization,
      createExecutor: (getCurrentTurnWorkDepth, isCallerCurrent) => {
        daemonExecutor = createCliActionExecutorFromCredentials({
          credentials, machineId: source.machineId, serverId: configuration.activeServerId, serverApiUrl: serverHttpBaseUrl,
          serverIdentityId: homeId, getCurrentTurnWorkDepth, isApprovalExecutionOriginCurrent: async () => await isCallerCurrent(),
          externalActionMachineRequestPrivateKey: keys.secretKey,
          externalActionMachineInstallationId: source.installationId,
          pluginActionExecutionOwner: 'current_process', pluginChangeService,
        });
        return daemonExecutor;
      },
    });
    const command = 'node /runtime/.runner-snapshots/plugin-install/dist/index.mjs';
    processIdentityBoundary.mockResolvedValue({ pid: process.pid, processStartTimeMs: 23_346, command });
    const processIdentity = await readProcessIdentityByPid(process.pid);
    if (processIdentity?.processStartTimeMs === undefined) throw new Error('Current process generation unavailable');
    const runner = { pid: process.pid, processStartTimeMs: processIdentity.processStartTimeMs,
      processCommandHash: hashProcessCommand(processIdentity.command), snapshotIdentity: 'snapshot:plugin-install' };
    const path = await createAgentRuntimeDaemonServiceAuthorityPath(configuration);
    const authority = { happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
      path, sessionId, runner, retainedAgent: createAgentSessionRunnerFactoryBinding({ v: 1,
        pluginId: 'acme.plugin', pluginVersion: '1.2.3', agentId: 'acme-agent', localAgentId: 'acme-agent',
        sourceCustody: { kind: 'managed', immutableGenerationId: `sha256:${'1'.repeat(64)}`, installSource: 'localPath' },
        locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
        normalizedModulePath: '/immutable/runtime.mjs', loadMode: 'immutable-js' }) };
    const publication = await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: 31_003,
      capability: 'P'.repeat(43), expectedPluginHardRevocationRevision: 0,
      readPluginHardRevocationRevision: async () => 0 });
    vi.stubEnv(HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY, path);
    const nativeFetch = globalThis.fetch;
    const fetchBoundary: typeof fetch = async (url, init) => {
      const parsed = new URL(String(url));
      if (parsed.hostname === '127.0.0.1' && parsed.port === '31003') {
        const request = AgentRuntimeDaemonServiceRequestV1Schema.parse(JSON.parse(String(init?.body)));
        if (request.operation.kind === 'agent_start.policy.read') {
          // A runner reads the Agent policy from its daemon before it changes a Machine.
          return Response.json({ ok: true, result: { kind: 'agent_start.policy',
            policy: projectRequesterAgentStartPolicyV1(settings) } });
        }
        if (request.operation.kind !== 'action.execute') throw new Error('Expected Action execution request');
        const outcome = await execute(request.operation, { sessionId, isCurrent: async () => true });
        return Response.json({ ok: true, result: { kind: 'action.execution',
          requestId: request.operation.requestId, outcome } });
      }
      if (String(url).startsWith(`${serverHttpBaseUrl}/v1/features`) || String(url).startsWith(`${serverHttpBaseUrl}/features`)) {
        return Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {
          serverIdentity: { serverIdentityId: homeId },
        } }));
      }
      return await nativeFetch(url, init);
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchBoundary);
    stubUndiciFetch(fetchBoundary);
    const witness = { ...operation.witness,
      causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'default' as const },
      agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 1, turnDepth: 2 } };
    const runtime = createHappierMcpServer({ sessionId, updateMetadata() {},
      getServerBinding: () => ({ serverId: configuration.activeServerId, serverUrl: serverHttpBaseUrl }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
      getMetadataSnapshot: () => createTestMetadata({ machineId: source.machineId }),
      getWorkDepth: () => 2, getHostTurnWorkDepth: () => 2,
      getActiveTurnAdmissionWitness: () => witness,
      getActiveTurnPermissionWitness: () => ({ turnId: witness.turnId,
        causalPermissionAuthority: witness.causalPermissionAuthority }),
      getStoredContentEncryptionContext: () => ({ mode: 'plain' }),
    }, { authorityScope: 'session', credentials: null,
      sessionCredentials: { token: 'restricted-runner-session-bearer', encryption: null }, accountSettings: settings });
    const mcpClient = new Client({ name: 'plugin-install-agent', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.mcp.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      const response = CallToolResultSchema.parse(await mcpClient.callTool({ name: 'action_execute', arguments: {
        actionId: 'plugins.install', input: installInput,
      } }));
      expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
      const block = response.content.find(item => item.type === 'text');
      if (!block || block.type !== 'text') throw new Error('Missing MCP plugin install result');
      const result: unknown = JSON.parse(block.text);
      expect(result).toMatchObject({
        kind: 'approval_request_created', artifactId: expect.any(String),
      });
      const artifactId = result && typeof result === 'object' && 'artifactId' in result
        ? String(result.artifactId) : '';
      const stored = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
        createCliApprovalsArtifactStore({ credentials }).approvalsGet({ artifactId, serverId: null }));
      expect(stored).toMatchObject({ preview: { pluginInstall: { permissionsDisclosure: 'daemonEvaluated',
        pendingReview: { pendingChangeId: 'pending-agent-install', review: { pluginId: 'happier.leads.fixture' } } } } });
      if (!stored || stored.v !== 2) throw new Error('Missing plugin install approval');
      expect(resolveApprovalRequestApproveAdmission(stored)).toMatchObject({ status: 'available' });
      expect(prepareExternalActionAuthorization).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();

      expect(await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
        createCliApprovalsArtifactStore({ credentials }).approvalsUpdate({ artifactId, serverId: null,
          request: approveWithoutAutomationChecks(stored) }))).toEqual({ ok: true });
      const rpc = new RpcHandlerManager({ scopePrefix: source.machineId, localMachineId: source.machineId,
        encryptionMode: 'plain', logger: () => {}, authorizeRequest: async () => ({ ok: true }) });
      registerApprovalRpcHandlers({ rpcHandlerManager: rpc, actionExecutor: daemonExecutor });
      const replay = await rpc.handleRequest({
        method: `${source.machineId}:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`,
        params: { artifactId }, callerAuthority: 'present_user',
      });
      expect(replay, JSON.stringify(replay)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: {
        kind: 'plugins_install', outcome: 'applied',
      } } } });
      expect(apply).toHaveBeenCalledTimes(1);
      expect(await rpc.handleRequest({
        method: `${source.machineId}:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`,
        params: { artifactId }, callerAuthority: 'present_user',
      }))
        .toMatchObject({ ok: true, result: { status: 'executed' } });

      // One review of a plugin source is open at a time, so the expired one is saved after the first ended.
      const staleRequest = ApprovalRequestV2Schema.parse({
        ...stored,
        createdAtMs: stored.createdAtMs + 1,
        updatedAtMs: stored.updatedAtMs + 1,
        executionOriginV1: { ...stored.executionOriginV1, requestId: 'stale-agent-install' },
        preview: { pluginInstall: { permissionsDisclosure: 'daemonEvaluated',
          pendingReview: { ...readPluginInstallApprovalPendingReview(stored.preview),
            pendingChangeId: 'pending-expired-agent-install' } } },
      });
      const staleStore = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createCliApprovalsArtifactStore({ credentials }));
      const staleArtifact = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
        staleStore.approvalsCreate({ request: staleRequest, serverId: null }));
      expect(await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => staleStore.approvalsUpdate({
        ...staleArtifact,
        serverId: null,
        request: approveWithoutAutomationChecks(staleRequest),
      }))).toEqual({ ok: true });
      const staleApproved = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
        staleStore.approvalsGet({ artifactId: staleArtifact.artifactId, serverId: null }));
      expect(staleApproved).toMatchObject({ status: 'approved' });
      const staleReplay = await rpc.handleRequest({
        method: `${source.machineId}:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`,
        params: { artifactId: staleArtifact.artifactId }, callerAuthority: 'present_user',
      });
      expect(staleReplay, JSON.stringify(staleReplay)).toMatchObject({ ok: true, result: { status: 'failed', execution: {
        ok: false, errorCode: 'plugin_change_expired',
      } } });
      expect(apply).toHaveBeenCalledTimes(1);
      expect([...resultPublications]).toEqual([`approval-result:${artifactId}`, `approval-result:${staleArtifact.artifactId}`]);
    } finally {
      await mcpClient.close();
      await runtime.mcp.close();
      await removeAgentRuntimeDaemonServiceAuthorityIfOwned({ ...authority,
        capabilityDigest: publication.capabilityDigest });
    }
  });

  it('requires original Home creator proof before a Session visual can use Account execution', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { session: ownedSessionRecord() } });
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('alice-daemon-token'), serverId: 'alice-home',
      serverHttpBaseUrl: 'https://alice-home.test', token: 'alice-daemon-token',
      createExecutor: () => createActionExecutor(createCliActionDeps({ token: 'alice-daemon-token', sessionId: '', mode: 'plain', ctx: null })),
    });
    const visual: Operation = { ...operation, actionId: 'session.board.item.upsert', input: { itemId: 'visual', expectedItemRevision: null,
      destination: 'transcript', item: { v: 1, title: 'Visual', frame: 'frameless', height: { mode: 'auto', fallback: 'regular' },
        source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'hello' } } } } } };
    expect(await execute(visual, { sessionId: 'bob-session', isCurrent: async () => true }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
        details: { reason: 'external_authorization_missing' } });
  });

  it('refuses a Session visual proof addressed to a Machine instead of its caller Session', async () => {
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(9));
    const serverHttpBaseUrl = 'https://visual-home.test';
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { session: ownedSessionRecord() } });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (String(url).endsWith('/verify')) return { status: 200, data: { ok: true } };
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      return { status: 200, data: { v: 1, token: 'visual-home-proof', binding: {
        serverIdentityId: 'srv_visual', accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain', machineId: 'machine', installationId: 'installation', actionId: 'session.board.item.upsert',
        requestId: request.envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        target: request.envelope.target, sessionActionOrigin: request.sessionActionOrigin, sessionActionSource: request.sessionActionSource,
      } } };
    });
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission(token), serverId: 'visual-profile', serverHttpBaseUrl, token,
      prepareExternalActionAuthorization: async ({ operation: action, sessionActionOrigin }) => {
        const authorization = await prepareExternalActionRequesterAccountAuthorization({ actionId: action.actionId, input: action.input,
          requestId: action.requestId, target, machineId: 'machine', sourceMachineId: 'machine', accountId: 'owner',
          accountEncryptionMode: 'plain', tokenEpochHint: 0, token, serverId: 'visual-profile', serverIdentityId: 'srv_visual',
          serverHttpBaseUrl, installationId: 'installation', privateKey: keys.secretKey, sessionActionOrigin });
        return authorization ? { authorization, target } : null;
      },
      createExecutor: () => createActionExecutor(createCliActionDeps({ token, sessionId: '', mode: 'plain', ctx: null })),
    });
    const visual: Operation = { ...operation, actionId: 'session.board.item.upsert', input: { itemId: 'visual', expectedItemRevision: null,
      destination: 'transcript', item: { v: 1, title: 'Visual', frame: 'frameless', height: { mode: 'auto', fallback: 'regular' },
        source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'hello' } } } } } };
    expect(await execute(visual, { sessionId: 'bob-session', isCurrent: async () => true }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
        details: { reason: 'external_authorization_binding_mismatch' } });
  });

  it.each([
    ...(['find', 'settings', 'link', 'client', 'source-move-remote-approval', 'visual', 'relation', 'relation-server-error', 'unsigned-visual', 'unsigned-server-error', 'unsigned-retired', 'unsigned-revoked', 'unsigned-foreign-home', 'unsigned-unavailable'] as const)
      .map(kind => ({ kind, requester: 'owner' as const })),
    ...(['find', 'settings'] as const).map(kind => ({ kind, requester: 'unknown' as const })),
  ])(
    'routes an installed Session $kind Action through its canonical approval replay owner ($requester requester)', async ({ kind, requester }) => {
    const unsigned = kind.startsWith('unsigned-');
    const relation = kind.startsWith('relation');
    const sourceMoveRemote = kind === 'source-move-remote-approval';
    const runnerCarrier = kind === 'find' || kind === 'settings' || kind === 'link';
    const publishesVisualResult = kind === 'visual' || kind === 'unsigned-visual' || kind === 'unsigned-server-error';
    const serverHttpBaseUrl = 'https://client-source.test';
    const homeId = 'srv_client-source';
    if (sourceMoveRemote) await updateSettings(settings => ({ ...settings, servers: { ...settings.servers,
      [configuration.activeServerId]: { id: configuration.activeServerId, name: configuration.activeServerId,
        serverUrl: serverHttpBaseUrl, webappUrl: serverHttpBaseUrl, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
        homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId,
          canonicalServerUrl: serverHttpBaseUrl, revision: 1, endpoints: [{ kind: 'https', url: serverHttpBaseUrl }] } },
    } }));
    const source = { machineId: 'source-machine', installationId: 'source-installation' };
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(42));
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'source-account', tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`, encryption: null,
      ...(runnerCarrier || sourceMoveRemote ? { credentialProvenance: 'stored_session' as const } : {}),
    };
    // Installation-file reads and Home HTTP are genuine boundaries; all signing,
    // Session custody, approval policy/currentness and reverse delivery stay real.
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
      version: 1, installationId: source.installationId, createdAt: 1,
      publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'),
      privateKey: Buffer.from(keys.secretKey).toString('base64url'),
    });
    const settings = AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1, actions: {
      'ui.find': { approvalRequiredSurfaces: ['agent'] },
      'session.board.item.upsert': { approvalRequiredSurfaces: ['agent'] },
      'session.manager.set': { approvalRequiredSurfaces: ['agent'] },
      'projects.sources.moveToTeam': { approvalRequiredSurfaces: ['agent'] },
    } } });
    setActiveAccountSettingsSnapshot({ source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
    const actionId = sourceMoveRemote ? 'projects.sources.moveToTeam' as const
      : kind === 'find' ? 'ui.find' as const
      : kind === 'settings' ? 'settings.set' as const
      : kind === 'link' ? 'sessions.external.link.ensure' as const
      : kind === 'client' ? 'relay.runtime.open_path' as const
      : relation ? 'session.manager.set' as const : 'session.board.item.upsert' as const;
    const input = sourceMoveRemote ? { serverId: homeId, sourceId: 'personal-source', expectedRevision: 1,
      teamId: 'destination-team', requestKey: 'source-move-remote-approval' }
      : kind === 'find' ? { op: 'set', query: 'approval needle' }
      : kind === 'settings' ? { anchor: 'transcript.pinEnabled', value: false }
      : kind === 'link' ? { machineId: source.machineId, agentId: 'codex', remoteSessionId: 'native-link', source: { kind: 'codexHome', home: 'user' } }
      : relation ? { sessionId: 'bob-session', managerSessionId: 'lead-session', expectedManagerSessionId: null }
      : kind === 'client' ? { path: '/home/user/.happier/logs/runtime.log' } : {
      itemId: 'visual', expectedItemRevision: null, destination: 'transcript', item: {
        v: 1, title: 'Visual', frame: 'frameless', height: { mode: 'auto', fallback: 'regular' },
        source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'Approved visual' } } },
      },
    };
    const target = runnerCarrier || sourceMoveRemote || kind === 'client' || relation ? { kind: 'machine' as const, machineId: source.machineId }
      : { kind: 'session' as const, sessionId: 'bob-session' };
    const revision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
    const mutations: unknown[] = [];
    const rawSession = { ...ownedSessionRecord({}, credentials.token, source.machineId),
      ...(runnerCarrier || sourceMoveRemote || publishesVisualResult ? { active: true } : {}),
    };
    const rows = new Map<string, Readonly<{ id: string }> & Record<string, unknown>>();
    const resultPublications = new Set<string>();
    const mintedRequests: unknown[] = [];
    let currentHomeId = homeId;
    let sessionCurrent = true;
    let accountCurrent = true;
    let accountContent: unknown = settings;
    let invocationRequestId = operation.requestId;
    const refusalDiagnostics = vi.spyOn(logger, 'warnLocalFile');
    const readRefusalDiagnostics = () => JSON.stringify(refusalDiagnostics.mock.calls
      .filter(([message]) => message === '[Session Account Action] Refused' || message === '[external-action-phase]'));
    const fetchFeatures = async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
      features: { sessions: { enabled: true, board: { enabled: true } } },
      capabilities: { serverIdentity: { serverIdentityId: currentHomeId } },
    })), { status: 200, headers: { 'Content-Type': 'application/json' } });
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchFeatures);
    if (!runnerCarrier) stubUndiciFetch(fetchFeatures);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(new URL(String(url)).origin).toBe(serverHttpBaseUrl);
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return accountCurrent
        ? { status: 200, data: AccountProfileResponseSchema.parse({ id: 'source-account' }) }
        : { status: 403, data: { error: 'forbidden' } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: accountContent }, version: 1 } };
      if (path === `/v1/machines/${source.machineId}`) return { status: 200, data: { machine: {
        ...ExternalActionMachineBootstrapV1Schema.parse({ id: source.machineId, active: true, kind: 'persistent',
          installationId: source.installationId, revokedAt: null, replacedByMachineId: null }),
        installationPublicKey: Buffer.from(keys.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
      } } };
      if (path.startsWith('/v1/artifacts/')) return { status: rows.has(path.split('/').at(-1)!) ? 200 : 404,
        data: rows.get(path.split('/').at(-1)!) };
      if (path.startsWith('/v2/sessions/bob-session/messages/by-local-id/')) {
        throw missingTranscriptMessage();
      }
      if (path === '/v2/sessions/bob-session') return { status: 200, data: { session: rawSession } };
      if (path === '/v2/sessions/lead-session') return { status: 200, data: { session: { ...rawSession, id: 'lead-session' } } };
      if (path === '/v2/sessions/bob-session/system-records/record') return { status: 200, data: { record: null } };
      throw new Error(`Unexpected client Action GET path ${path}`);
    });
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      expect(new URL(String(config.url)).origin).toBe(serverHttpBaseUrl);
      if (config.method === 'GET' && new URL(String(config.url)).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      if (sourceMoveRemote && config.method === 'GET') {
        const path = new URL(String(config.url)).pathname;
        if (path === '/v1/projects/sources/personal-source') return { status: 200, data: { ok: true, canManage: true,
          source: { id: 'personal-source', revision: 1, name: 'Personal source',
            owner: { kind: 'account', accountId: 'source-account' }, audience: [], createdByAccountId: 'source-account' } } };
        if (path === '/v1/projects/personal-source/deployment-defaults') return { status: 200,
          data: { ok: true, projectSourceId: 'personal-source', sourceRevision: 1, revision: 0, content: null } };
        if (path === '/v1/deployments/environments') return { status: 200,
          data: { ok: true, items: [], nextCursor: null } };
      }
      if (config.method === 'POST' && new URL(String(config.url)).pathname === ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1)
        return accountCurrent ? { status: 200, data: { tokens: [] } }
          : { status: 403, data: { error: 'forbidden' } };
      if (config.method === 'PUT' && new URL(String(config.url)).pathname === '/v2/sessions/bob-session/board') {
        const body: unknown = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        if (unsigned) {
          expect(config.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
          expect(config.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBeUndefined();
        } else expect(verifyExternalActionMachineRequestV1({ authorizationToken: 'source-home-proof', effectActionId: actionId,
          target, installationId: source.installationId, requestId: operation.requestId, method: 'PUT',
          path: '/v2/sessions/bob-session/board', body,
          signature: String(config.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: keys.publicKey })).toBe(true);
        // HTTP is the boundary: the live serialization-aborted transaction
        // publishes a 500 and commits no Session item.
        if (kind === 'unsigned-server-error') return { status: 500, data: {
          error: 'Internal Server Error', message: 'could not serialize access due to concurrent update',
        } };
        mutations.push(body);
        return { status: 200, data: { operation: 'upsert_item', itemId: 'visual', outcome: 'created', itemRevision: revision } };
      }
      throw new Error(`Unexpected client Action request path ${new URL(String(config.url)).pathname}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected HTTP object body');
      expect(new URL(String(url)).origin).toBe(serverHttpBaseUrl);
      const path = new URL(String(url)).pathname;
      if ((publishesVisualResult || sourceMoveRemote) && path === '/v2/sessions/bob-session/pending') {
        return acceptApprovalResult(body, resultPublications);
      }
      if (path === '/v2/account/settings') {
        const content = Reflect.get(body, 'content');
        if (!content || typeof content !== 'object' || Reflect.get(content, 't') !== 'plain') throw new Error('Expected plain settings');
        accountContent = Reflect.get(content, 'v');
        mutations.push(accountContent);
        return { status: 200, data: { success: true, version: 2 } };
      }
      if (path === '/v1/sessions/bob-session/manager') {
        expect(relation).toBe(true);
        expect(body).toEqual({ managerSessionId: 'lead-session', expectedManagerSessionId: null });
        expect(verifyExternalActionMachineRequestV1({ authorizationToken: 'source-home-proof', effectActionId: actionId,
          target, installationId: source.installationId, requestId: operation.requestId, method: 'POST', path, body,
          signature: String(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: keys.publicKey })).toBe(true);
        if (kind === 'relation-server-error') return { status: 500, data: {
          error: 'Internal Server Error', message: 'could not serialize access due to concurrent update',
        } };
        mutations.push(body);
        return { status: 200, data: { ok: true, sessionId: 'bob-session', managerSessionId: 'lead-session', attachedAt: 1 } };
      }
      if (path === '/v2/sessions/lookup-by-tags') {
        const tags: unknown = Reflect.get(body, 'tags');
        expect(tags).toEqual([expect.stringMatching(relation ? /^(bob|lead)-session$/ : /^bob-session$/)]);
        if (!Array.isArray(tags) || typeof tags[0] !== 'string') throw new Error('Invalid Session lookup tags');
        return { status: 200, data: { sessions: [{ ...rawSession, id: tags[0] }] } };
      }
      if (path.endsWith('/execution-authorization')) {
        const request = externalActionExecutionAuthorizationRequestSchemaForActionV1(actionId).parse(body);
        mintedRequests.push(request);
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.envelope);
        return { status: 200, data: { v: 1, token: 'source-home-proof', binding: {
          accountId: 'source-account', custodianAccountId: 'source-account', authentication: { kind: 'account', tokenEpoch: 0 },
          serverIdentityId: homeId, ...source, actionId, requestId: request.envelope.requestId, target,
          accountEncryptionMode: 'plain', sessionActionOrigin: request.sessionActionOrigin,
          sessionActionSource: request.sessionActionSource, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } } };
      }
      if (path.endsWith('/verify')) {
        expect(verifyExternalActionMachineRequestV1({ authorizationToken: 'source-home-proof', effectActionId: actionId,
          target, installationId: source.installationId, requestId: invocationRequestId, method: 'POST', path, body,
          signature: String(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: keys.publicKey })).toBe(true);
        return { status: 200, data: { ok: true } };
      }
      if (path === '/v1/artifacts') {
        const id = String(Reflect.get(body, 'id'));
        rows.set(id, { ...body, id, ownerAccountId: 'source-account', access: 'owner', encryptionMode: 'plain',
          publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: { id, headerVersion: 1, bodyVersion: 1 } };
      }
      if (path === '/v1/artifacts/read') return artifactReadResponse(body, id => rows.get(id) ?? null);
      if (path.startsWith('/v1/artifacts/')) {
        const row = rows.get(path.split('/').at(-1)!)!;
        expect(Reflect.get(body, 'expectedHeaderVersion')).toBe(row.headerVersion);
        expect(Reflect.get(body, 'expectedBodyVersion')).toBe(row.bodyVersion);
        const headerVersion = Number(row.headerVersion) + 1;
        const bodyVersion = Number(row.bodyVersion) + 1;
        rows.set(String(row.id), { ...row, header: Reflect.get(body, 'header'), body: Reflect.get(body, 'body'), headerVersion, bodyVersion });
        return { status: 200, data: { success: true, headerVersion, bodyVersion } };
      }
      throw new Error(`Unexpected client Action path ${path}`);
    });
    const deliveries: ReturnType<typeof UiActionDispatchRequestV1Schema.parse>[] = [];
    let completeClient!: () => void;
    const clientCompleted = new Promise<void>(resolve => { completeClient = resolve; });
    // Find acts on the view of the Agent's own Session, so only the App showing it answers.
    const clientMethod = kind === 'find' ? sessionUiActionClientRpcMethod() : RPC_METHODS.UI_ACTION_EXECUTE;
    const reverse = createClientActionReverseDispatcher(() => ({
      hasConnectedClientRpcHandler: method => method === clientMethod,
      // Connected-client RPC is this slice's outer boundary. The paired UI test
      // owns the real receiver/native operation, not an in-process substitute here.
      callConnectedClientRpc: async (method, payload, options) => {
        expect(method).toBe(clientMethod);
        deliveries.push(UiActionDispatchRequestV1Schema.parse(payload));
        options.onIssued();
        await clientCompleted;
        return { ok: true, result: { v: 1, execution: { ok: true, result: kind === 'find'
          ? { status: 'results', current: 1, total: 1, coverage: 'loaded' }
          : sourceMoveRemote ? ProjectSourcesMoveToTeamOutputV1Schema.parse({ kind: 'completed',
            source: { id: 'personal-source', revision: 2, name: 'Personal source',
              owner: { kind: 'team', teamId: 'destination-team' }, audience: [], createdByAccountId: 'source-account' },
            childOperations: [] }) : { status: 'completed' } } } };
      },
    }));
    let executor!: ReturnType<typeof createCliActionExecutorFromCredentials>;
    const linkCalls: unknown[] = [];
    const createExecutor = (getCurrentTurnWorkDepth: (turnId?: string) => number | undefined,
      isCallerCurrent: () => Promise<boolean>) => {
      const currentness = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({ credentials,
        machineId: source.machineId, serverId: configuration.activeServerId, serverApiUrl: serverHttpBaseUrl,
        isSessionCallerCurrent: async ({ caller }) => sessionCurrent && caller.sessionId === 'bob-session' && await isCallerCurrent() });
      if (!currentness) throw new Error('Missing credentialed currentness owner');
      executor = createCliActionExecutorFromCredentials({ credentials, machineId: source.machineId,
        serverId: configuration.activeServerId, serverApiUrl: serverHttpBaseUrl, serverIdentityId: homeId,
        externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: source.installationId,
        getCurrentTurnWorkDepth, isApprovalExecutionOriginCurrent: currentness,
        ...(runnerCarrier ? { machineAdmissionTransport: async (request) => {
          expect(request.sessionId).toBe('bob-session');
          expect(request.targetMachineId).toBe(source.machineId);
          expect(request.localId).toEqual(expect.stringMatching(/^approval-result:/));
          expect(request.requestedAction).toEqual({ v: 1, kind: 'enqueue' });
          const status = resultPublications.has(request.localId) ? 'alreadyAccepted' as const : 'accepted' as const;
          resultPublications.add(request.localId);
          return { status, localId: request.localId };
        } } : {}),
        ...(kind === 'link' ? { hostExternalSessionAction: createHostExternalSessionActionAdapter({
          credentials,
          execute: async request => {
            expect(request.actionId).toBe(actionId);
            linkCalls.push(request.input);
            return { ok: true, result: { ok: true, sessionId: 'linked-session', created: true } };
          },
        }) } : {}),
        ...(runnerCarrier ? { readCredentials: async () => credentials } : {}),
        clientActionExecute: reverse, pluginActionExecutionOwner: 'current_process' });
      return executor;
    };
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission(credentials.token), serverId: configuration.activeServerId, serverHttpBaseUrl,
      token: credentials.token, machineId: source.machineId,
      prepareExternalActionAuthorization: async admission => {
        invocationRequestId = admission.operation.requestId;
        let authorization = await prepareExternalActionRequesterAccountAuthorization({ actionId, input, requestId: invocationRequestId,
          target, machineId: source.machineId, sourceMachineId: source.machineId, accountId: 'source-account',
          accountEncryptionMode: 'plain', tokenEpochHint: 0, token: credentials.token,
          serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl,
          installationId: source.installationId, privateKey: keys.secretKey, sessionActionOrigin: admission.sessionActionOrigin,
          isCurrent: admission.isCallerCurrent, signal: admission.authority.signal });
        if (authorization && sourceMoveRemote) {
          // The installed Session preparer attaches these exact-Session Account
          // ports after minting; Source review consumes the same real projection.
          authorization = await projectRequesterAccountActionAuthorization({ authorization,
            serverIdentityId: homeId, bootstrap: { credentials, serverHttpBaseUrl,
              attribution: { serverId: configuration.activeServerId, accountId: 'source-account', ...source },
              getBoundSessionId: () => 'bob-session', isCurrent: admission.isCallerCurrent },
            signal: admission.authority.signal });
        }
        return authorization ? { authorization, target } : null;
      },
      createExecutor,
    });
    let runnerMcp: ReturnType<typeof createHappierMcpServer> | undefined;
    let runnerClient: Client | undefined;
    if (runnerCarrier) {
      const command = 'node /runtime/.runner-snapshots/approval-origin/dist/index.mjs';
      const runner = { pid: process.pid, processStartTimeMs: 23349, processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:approval-origin' };
      processIdentityBoundary.mockResolvedValue({ pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, command });
      const path = await createAgentRuntimeDaemonServiceAuthorityPath(configuration);
      const authority = { happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
        path, sessionId: 'bob-session', runner, retainedAgent: createAgentSessionRunnerFactoryBinding({ v: 1,
          pluginId: 'acme.plugin', pluginVersion: '1.2.3', agentId: 'acme-agent', localAgentId: 'acme-agent',
          sourceCustody: { kind: 'managed', immutableGenerationId: `sha256:${'1'.repeat(64)}`, installSource: 'localPath' },
          locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
          normalizedModulePath: '/immutable/runtime.mjs', loadMode: 'immutable-js' }) };
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: 31004, capability: 'R'.repeat(43) });
      vi.stubEnv(HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY, path);
      stubUndiciFetch(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (new URL(String(url)).port !== '31004') return await fetchFeatures();
        const request = AgentRuntimeDaemonServiceRequestV1Schema.parse(JSON.parse(String(init?.body)));
        if (request.operation.kind !== 'action.execute') throw new Error('Expected runner Action');
        const outcome = await execute(request.operation, { sessionId: 'bob-session', isCurrent: async () => true });
        return Response.json({ ok: true, result: { kind: 'action.execution', requestId: request.operation.requestId, outcome } });
      });
      const witness = { ...operation.witness, callerPermissionMode: 'default' as const,
        actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({
          requestRef: operation.witness.inputId, persona: { serverId: configuration.activeServerId, sessionId: 'bob-session' },
          // Human ingress retains the authenticated Home receipt; machine input
          // without an original cause remains unknown, even for this owned Session.
          origin: null, messageRole: 'user', inputAdmissionReceipt: requester === 'owner'
            ? { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'source-account', sessionRelationship: 'owner' }
            : { v: 1, issuer: 'authenticatedMachine' },
        }),
      };
      runnerMcp = createHappierMcpServer({ sessionId: 'bob-session', updateMetadata() {},
        getServerBinding: () => ({ serverId: configuration.activeServerId, serverUrl: serverHttpBaseUrl }),
        getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({
          features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } },
        }) }),
        rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'bob-session', encryptionMode: 'plain' }),
        getStoredContentEncryptionContext: () => ({ mode: 'plain' }),
        getActiveTurnAdmissionWitness: () => witness,
        getActiveTurnPermissionWitness: () => ({ turnId: witness.turnId,
          causalPermissionAuthority: witness.causalPermissionAuthority }),
        getWorkDepth: () => 2, getHostTurnWorkDepth: () => 2,
      }, { authorityScope: kind === 'link' ? 'account' : 'session', accountSettings: settings, ...(kind === 'link' ? { credentials } : {}) });
      runnerClient = new Client({ name: 'approval-origin', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await runnerMcp.mcp.connect(serverTransport); await runnerClient.connect(clientTransport);
      onTestFinished(async () => { await runnerClient?.close(); await runnerMcp?.mcp.close();
        await removeAgentRuntimeDaemonServiceAuthorityIfOwned({ ...authority, capabilityDigest: hashPrivateBearer('R'.repeat(43)) }); });
    }
    const mcp = unsigned ? createHappierMcpServer({
      sessionId: 'bob-session', getServerBinding: () => ({ serverId: configuration.activeServerId, serverUrl: serverHttpBaseUrl }),
      getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({
        features: { sessions: { enabled: true, board: { enabled: true } } }, capabilities: { serverIdentity: { serverIdentityId: homeId } },
      }) }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'bob-session', encryptionMode: 'plain' }),
      updateMetadata() {}, getMetadataSnapshot: () => createTestMetadata({ machineId: source.machineId, permissionMode: 'default' }),
      getCurrentSessionLocation: () => ({ machineId: source.machineId, path: '/workspace' }),
      getPermissionMode: () => 'default', getWorkDepth: () => 1,
      getHostTurnWorkDepth: () => kind === 'unsigned-unavailable' ? undefined : 2,
      getActiveTurnPermissionWitness: () => ({ turnId: operation.witness.turnId,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } }),
      getStoredContentEncryptionContext: () => ({ mode: 'plain' }),
    }, { credentials, accountSettings: settings }) : null;
    let mcpClient: Client | null = null;
    if (mcp) onTestFinished(async () => { await mcpClient?.close(); await mcp.mcp.close(); });
    if (mcp) createExecutor(() => 2, async () => true);
    const callMcp = async () => {
      if (!mcp) throw new Error('Missing MCP factory');
      if (kind !== 'unsigned-visual' && kind !== 'unsigned-server-error') {
        return await mcp.executeTool({ toolName: 'action_execute', args: { actionId, input }, toolCallId: 'unsigned-visual' });
      }
      mcpClient = new Client({ name: 'daemon-visual-agent', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await mcp.mcp.connect(serverTransport);
      await mcpClient.connect(clientTransport);
      await mcpClient.listTools();
      const result = await mcpClient.callTool({ name: 'action_execute', arguments: { actionId, input } });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      const block = result.content.find(item => item.type === 'text');
      if (!block || block.type !== 'text') throw new Error('Missing action_execute text result');
      const execution: unknown = JSON.parse(block.text);
      expect(execution).toMatchObject({ kind: 'approval_request_created', artifactId: expect.any(String) });
      return { ok: true as const, result: execution };
    };
    let settled = false;
    const pending = (runnerClient ? runnerClient.callTool({ name: 'action_execute', arguments: { actionId, input } }).then(raw => {
      const response = CallToolResultSchema.parse(raw);
      const block = response.content.find(item => item.type === 'text');
      if (block?.type !== 'text') throw new Error('Missing runner result');
      return response.isError ? { ok: false as const, result: JSON.parse(block.text) as unknown }
        : { ok: true as const, result: JSON.parse(block.text) as unknown };
    }) : mcp ? callMcp()
      : execute({ ...operation, actionId, input, surface: 'mcp', witness: { ...operation.witness, callerPermissionMode: 'default' } },
        { sessionId: 'bob-session', isCurrent: async () => true })).then(result => { settled = true; return result; });
    // An assertion may fail while a blocking approval is still pending.
    // Attach its teardown rejection handler before closing the MCP connection.
    void pending.catch(() => undefined);
    if (kind === 'unsigned-unavailable') {
      expect(await pending).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      expect(rows.size).toBe(0);
      expect(mutations).toEqual([]);
      return;
    }
    if (requester === 'unknown') {
      expect(await pending, readRefusalDiagnostics()).toMatchObject({ ok: false, result: { errorCode: 'approval_requester_unavailable' } });
      expect(rows.size).toBe(0);
      expect(deliveries).toEqual([]);
      expect(mutations).toEqual([]);
      return;
    }
    await vi.waitFor(async () => {
      if (settled && rows.size === 0) {
        const result = await pending;
        expect(result.ok, readRefusalDiagnostics()).toBe(true);
      }
      expect(rows.size).toBe(1);
    });
    const artifactId = [...rows.keys()][0]!;
    const store = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createCliApprovalsArtifactStore({ credentials }));
    const open = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsGet({ artifactId, serverId: null }));
    if (!open || open.v !== 2) throw new Error('Missing Session approval origin');
    expect(open.executionOriginV1).toMatchObject({ serverId: configuration.activeServerId, serverIdentityId: homeId,
      machineId: source.machineId, authority: 'account_automation', surface: 'agent' });
    if (runnerCarrier) {
      expect(open.executionOriginV1.accountId).toBe('source-account');
      expect(open.executionOriginV1.actionRequestAttributionV1?.requester).toEqual({
        serverId: configuration.activeServerId, accountId: 'source-account',
      });
      expect(open).not.toHaveProperty('requesterConfirmation');
    }
    if (mcp || kind === 'link') {
      expect(resolveApprovalExecutor(open).kind).toBe('daemon');
      if (kind === 'link') {
        // 20fa91956ce uses the proof-carrying host transport for local links.
        expect(open.executionOriginV1.externalActionExecutionAuthorization).toMatchObject({ v: 1,
          binding: { actionId, target } });
        const signature = open.executionOriginV1.externalActionInputSignature;
        if (!signature) throw new Error('Missing signed link approval origin');
        expect(verifyExternalActionApprovalInputV1({ authorizationToken: 'source-home-proof', actionId,
          input: open.actionArgs, target, signature, publicKey: keys.publicKey })).toBe(true);
        expect(mintedRequests).toEqual([expect.objectContaining({
          envelope: { v: 1, input, target, requestId: invocationRequestId },
          sessionActionSource: source, installationProof: expect.any(Object),
        })]);
      } else {
        expect(open.executionOriginV1.externalActionExecutionAuthorization).toBeUndefined();
        expect(open.executionOriginV1.externalActionInputSignature).toBeUndefined();
        expect(mintedRequests).toEqual([]);
      }
    } else {
      if (!runnerCarrier) expect(resolveApprovalExecutor(open).kind).toBe(sourceMoveRemote || kind === 'client' || relation ? 'app' : 'daemon');
      if (!open.executionOriginV1.externalActionInputSignature) throw new Error('Missing signed client approval origin');
      expect(open.executionOriginV1).toMatchObject({ accountId: 'source-account', requestId: invocationRequestId, target });
      expect(verifyExternalActionApprovalInputV1({ authorizationToken: 'source-home-proof', actionId, input: open.actionArgs, target,
        signature: open.executionOriginV1.externalActionInputSignature, publicKey: keys.publicKey })).toBe(true);
      expect(mintedRequests).toEqual([expect.objectContaining({ sessionActionSource: source, installationProof: expect.any(Object) })]);
    }
    expect(deliveries).toEqual([]);
    expect(mutations).toEqual([]);
    if (runnerCarrier) {
      expect(linkCalls).toEqual([]);
      completeClient();
      const approved = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: configuration.activeServerId,
        serverIdentityId: homeId, runtimeAccountId: 'source-account',
      });
      // Durable requests finish at creation; the approving app owns client
      // execution through its generic UI dispatcher.
      expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true });
      expect(await pending).toMatchObject({ ok: true });
      if (kind === 'find') {
        expect(resolveApprovalExecutor(open)).toEqual({ kind: 'app', placement: 'client' });
        expect(approved).toMatchObject({ ok: true, result: { status: 'executed', execution: {
          ok: true, result: { status: 'results', current: 1, total: 1, coverage: 'loaded' },
        } } });
        expect(deliveries).toMatchObject([{ actionId: 'ui.find', input }]);
      }
      if (kind === 'settings') {
        expect(mutations).toHaveLength(1);
        expect(AccountSettingsSchema.parse(accountContent).transcriptMessagePinActionEnabled).toBe(false);
      }
      if (kind === 'link') expect(linkCalls).toEqual([input]);
      expect(await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsGet({ artifactId, serverId: null })))
        .toMatchObject({ status: 'executed', execution: { ok: true } });
      return;
    }
    expect(await pending).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
    if (sourceMoveRemote) {
      // Automatic Session production above minted and signed this target. A
      // contextual Machine on the deciding CLI must not replace that authority.
      expect(resolveApprovalExecutor(open)).toEqual({ kind: 'app', placement: 'client' });
      const originalAuthority = structuredClone(open.executionOriginV1);
      const rpc = new RpcHandlerManager({ scopePrefix: source.machineId, localMachineId: source.machineId,
        encryptionMode: 'plain', logger: () => {}, authorizeRequest: async () => ({ ok: true }) });
      registerApprovalRpcHandlers({ rpcHandlerManager: rpc, actionExecutor: executor });
      // Machine RPC and connected-client RPC are the genuine process/network
      // boundaries; the credentialed producer, CAS, replay and dispatcher run.
      const originReplays: { before: Awaited<ReturnType<typeof store.approvalsGet>>; outcome: unknown }[] = [];
      vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
        expect(request.machineId).toBe(source.machineId);
        const before = await runWithServerHttpBaseUrl(serverHttpBaseUrl,
          () => store.approvalsGet({ artifactId, serverId: null }));
        const outcome = await rpc.handleRequest({ method: `${source.machineId}:${request.method}`,
          params: request.request, callerAuthority: 'present_user' });
        originReplays.push({ before, outcome });
        return outcome;
      });
      const decider = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
        serverId: configuration.activeServerId, serverIdentityId: homeId, serverApiUrl: serverHttpBaseUrl,
        machineId: 'unrelated-context-machine', externalActionClient: true });
      const decide = () => decider.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: configuration.activeServerId, serverIdentityId: homeId, runtimeAccountId: 'source-account',
      });
      completeClient();
      const decisionResult = await decide();
      expect(originReplays[0]?.before).toMatchObject({ status: 'approved', decision: { kind: 'approve', authority: 'present_user' } });
      const firstOutcome = originReplays[0]?.outcome;
      const firstFailure = ActionExecuteFailureSchema.safeParse(firstOutcome);
      expect(firstOutcome, firstFailure.success ? firstFailure.data.errorCode : undefined).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true,
        result: { kind: 'completed', source: { owner: { kind: 'team', teamId: 'destination-team' } } } } } });
      expect(decisionResult, JSON.stringify(decisionResult.ok ? { ok: true } : {
        ok: false, errorCode: decisionResult.errorCode, effectAttempted: decisionResult.effectAttempted,
      })).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true,
        result: { kind: 'completed', source: { id: 'personal-source', owner: { kind: 'team', teamId: 'destination-team' } } } } } });
      expect(deliveries).toMatchObject([{ actionId: 'projects.sources.moveToTeam', input }]);
      expect(await decide()).toMatchObject({ ok: true, result: { status: 'executed' } });
      for (const { before, outcome } of originReplays.slice(1)) {
        expect(before).toMatchObject({ status: 'executed', decision: { kind: 'approve', authority: 'present_user' } });
        expect(outcome).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true,
          result: { kind: 'completed', source: { owner: { kind: 'team', teamId: 'destination-team' } } } } } });
      }
      expect(deliveries).toHaveLength(1);
      expect([...resultPublications]).toEqual([`approval-result:${artifactId}`]);
      const retained = await runWithServerHttpBaseUrl(serverHttpBaseUrl,
        () => store.approvalsGet({ artifactId, serverId: null }));
      expect(retained).toMatchObject({ status: 'executed', actionArgs: null,
        executionOriginV1: originalAuthority, execution: { ok: true } });
      expect(rows.size).toBe(1);
      return;
    }
    // The approving device writes the strict approved Artifact, then calls the
    // actual public replay RPC with its authenticated human transport authority.
    expect(await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsUpdate({ artifactId, serverId: null,
      request: approveWithoutAutomationChecks(open) }))).toEqual({ ok: true });
    expect(await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsGet({ artifactId, serverId: null })))
      .toMatchObject({ status: 'approved' });
    if (resolveApprovalExecutor(open).kind !== 'daemon') {
      expect(deliveries).toEqual([]);
      expect(mutations).toEqual([]);
      return;
    }
    const rpc = new RpcHandlerManager({ scopePrefix: source.machineId, localMachineId: source.machineId,
      encryptionMode: 'plain', logger: () => {}, authorizeRequest: async () => ({ ok: true }) });
    registerApprovalRpcHandlers({ rpcHandlerManager: rpc, actionExecutor: executor });
    if (kind === 'unsigned-retired') sessionCurrent = false;
    if (kind === 'unsigned-revoked') accountCurrent = false;
    if (kind === 'unsigned-foreign-home') currentHomeId = 'srv_foreign-home';
    const replay = await rpc.handleRequest({ method: `${source.machineId}:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`,
      params: { artifactId }, callerAuthority: 'present_user' });
    if (kind === 'unsigned-retired') {
      // The Session that asked has ended, so its Ask ends too, without running anything.
      const refused = { status: 'failed', execution: { ok: false, effectAttempted: false,
        errorCode: 'approval_stale', details: { reason: 'session_changed' } } };
      expect(replay).toMatchObject({ ok: true, result: refused });
      expect(mutations).toEqual([]);
      expect(await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsGet({ artifactId, serverId: null })))
        .toMatchObject(refused);
      return;
    }
    if (unsigned && kind !== 'unsigned-visual' && kind !== 'unsigned-server-error') {
      expect(replay).toMatchObject({ ok: false, errorCode: 'approval_stale' });
      expect(mutations).toEqual([]);
      const retained = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsGet({ artifactId, serverId: null }));
      expect(retained).toMatchObject({ status: 'approved' });
      expect(retained).not.toHaveProperty('execution');
      return;
    }
    expect(replay, JSON.stringify(replay)).toMatchObject({ ok: true });
    if (publishesVisualResult) {
      expect([...resultPublications]).toEqual([`approval-result:${artifactId}`]);
    }
    if (kind === 'unsigned-server-error' || kind === 'relation-server-error') {
      const errorCode = relation ? 'action_failed' : 'server_error';
      expect(replay).toMatchObject({ result: { status: 'failed', execution: { ok: false, errorCode } } });
      expect(mutations).toEqual([]);
      expect(await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsGet({ artifactId, serverId: null })))
        .toMatchObject({ status: 'failed', execution: { ok: false, errorCode } });
      return;
    }
    if (kind !== 'client') {
      const outcome = Reflect.get(replay as object, 'result');
      expect(Reflect.get(outcome, 'status'), JSON.stringify(Reflect.get(outcome, 'execution'))).toBe('executed');
      if (relation) {
        expect(replay).toMatchObject({ result: { status: 'executed', execution: { ok: true, result: {
          ok: true, sessionId: 'bob-session', managerSessionId: 'lead-session', attachedAt: 1,
        } } } });
        expect(mutations).toEqual([{ managerSessionId: 'lead-session', expectedManagerSessionId: null }]);
      } else {
        expect(replay).toMatchObject({ result: { status: 'executed', execution: { ok: true, result: {
          sessionId: 'bob-session', result: { itemId: 'visual', itemRevision: revision, outcome: 'created' },
        } } } });
        expect(mutations).toEqual([expect.objectContaining({ itemId: 'visual', itemContent: { t: 'plain', v:
          expect.objectContaining({ destination: 'transcript', source: {
            kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'Approved visual' } },
          } }) } })]);
      }
      expect(await rpc.handleRequest({ method: `${source.machineId}:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`,
        params: { artifactId }, callerAuthority: 'present_user' })).toMatchObject({ ok: true });
      expect(mutations).toHaveLength(1);
      expect(await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsGet({ artifactId, serverId: null })))
        .toMatchObject({ status: 'executed', execution: { ok: true } });
      expect(open.executionOriginV1.caller).toEqual(operation.witness.agentStartCaller);
      return;
    }
  });

  it('binds a native client Home approval to the authenticated daemon Machine without public API authorization', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { session: ownedSessionRecord() } });
    let persisted: ApprovalRequest | undefined;
    let delivered = 0;
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('alice-daemon-token'), serverId: 'alice-home', serverHttpBaseUrl: 'https://alice-home.test',
      machineId: 'alice-machine', token: 'alice-daemon-token',
      createExecutor: () => createActionExecutor({
        ...createCliActionDeps({ token: 'alice-daemon-token', sessionId: '', mode: 'plain', ctx: null }),
        // Artifact persistence and reverse socket delivery leave the process.
        approvalsCreate: async ({ request }) => {
          persisted = StoredApprovalRequestSchema.parse(request);
          return { artifactId: 'native-home-approval' };
        },
        clientActionExecute: async () => { delivered += 1; return { ok: true, result: { status: 'completed' } }; },
      }),
    });
    const result = await execute({ ...operation, actionId: 'account.home_continuation.invoke',
      input: { operation: 'refresh', commandId: 'current-ui:home' } }, { sessionId: 'bob-session', isCurrent: async () => true });
    expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'native-home-approval' } });
    const stored = StoredApprovalRequestSchema.parse(persisted);
    expect(stored).toMatchObject({ actionId: 'account.home_continuation.invoke',
      actionArgs: { operation: 'refresh', commandId: 'current-ui:home' },
      executionOriginV1: { authority: 'account_automation', machineId: 'alice-machine',
        caller: operation.witness.agentStartCaller } });
    if (stored.v !== 2) throw new Error('Native approval must retain current execution origin');
    expect(stored.executionOriginV1.externalActionExecutionAuthorization).toBeUndefined();
    expect(resolveApprovalExecutor(stored)).toEqual({ kind: 'app', placement: 'client' });
    expect(delivered).toBe(0);
  });
  it('selects the reviewed managed controller before minting rather than the originating Session Machine', () => {
    const controller = { machineId: 'remote-controller', installationId: 'remote-installation' };
    const common = { homeId: 'srv_source', controller, contribution: { pluginId: 'acme.compute', localId: 'vm' } };
    expect(resolveExternalActionMachineTarget({ actionId: 'machines.provisioners.check', rawInput: common,
      fallbackMachineId: 'source-machine' })).toEqual({ kind: 'ready', machineId: controller.machineId });
    expect(resolveExternalActionMachineTarget({ actionId: 'machines.managed.acquire', rawInput: { enrollmentIdentity: { kind: 'existingUser', role: 'personal' }, selection: {
      kind: 'one-off', homeId: common.homeId, controller,
      launch: { provider: common.contribution, schemaVersion: 1, name: 'guest', choices: {} },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    } }, fallbackMachineId: 'source-machine' })).toEqual({ kind: 'ready', machineId: controller.machineId });
    expect(resolveExternalActionMachineTarget({ actionId: 'machines.provisioners.check', rawInput: common,
      target: { kind: 'machine', machineId: 'source-machine' } })).toMatchObject({ kind: 'rejected',
      execution: { errorCode: 'target_not_local' } });
  });

  it.each([
    ['agent', 'machines.provisioners.check', 'local'], ['mcp', 'machines.provisioners.check', 'local'],
    ['agent', 'machines.managed.inspect', 'local'], ['mcp', 'machines.managed.inspect', 'local'],
    ['agent', 'machines.provisioners.check', 'rpc'], ['agent', 'machines.managed.inspect', 'rpc'],
    ['agent', 'machines.managed.acquire', 'rpc'],
    ['agent', 'machines.managed.acquire', 'foreign-custodian-rpc'],
    ['agent', 'machines.provisioners.check', 'foreign-custodian-rpc'], ['agent', 'machines.managed.inspect', 'foreign-custodian-rpc'],
  ] as const)('executes %s %s through the original Home and current native owner over %s', async (surface, actionId, delivery) => {
    const serverHttpBaseUrl = 'https://managed-source.test';
    if (delivery === 'foreign-custodian-rpc') {
      // The receiver watches the guest's Account over its Home socket while it works as them.
      const channel = await createRequesterCurrentnessSocketHarness();
      onTestFinished(() => channel.close());
    }
    const homeId = 'srv_source';
    const source = { machineId: 'source-machine', installationId: 'source-installation' };
    const controller = delivery !== 'local' ? { machineId: 'remote-controller', installationId: 'receiver-installation' } : source;
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'source-account', tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`, encryption: null };
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(31));
    const sourceKeys = delivery !== 'local' ? installationKeyPairFixture(new Uint8Array(32).fill(32)) : keys;
    const custodianAccountId = delivery === 'foreign-custodian-rpc' ? 'custodian-account' : 'source-account';
    const receiverCredentials = delivery === 'foreign-custodian-rpc'
      ? { token: `fixture.${Buffer.from(JSON.stringify({ sub: custodianAccountId, tokenEpoch: 0,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`, encryption: null } : credentials;
    await updateSettings(settings => ({ ...settings, servers: { ...settings.servers,
      [configuration.activeServerId]: { id: configuration.activeServerId, name: 'Source Home', serverUrl: serverHttpBaseUrl,
        webappUrl: serverHttpBaseUrl, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
        homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId,
          canonicalServerUrl: serverHttpBaseUrl, revision: 1, endpoints: [{ kind: 'https', url: serverHttpBaseUrl }] } },
    } }));
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
    if (delivery === 'foreign-custodian-rpc' && actionId === 'machines.managed.acquire') {
      setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({ actionsSettingsV1: {
        v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.managed.acquire': ['agent'] },
      } }), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(receiverCredentials) });
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } },
    })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const native = nativeFixture({ privateNative: true });
    let machine = ManagedMachineV1Schema.parse({ id: 'managed', homeId, custodianAccountId, controller,
      launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'guest', choices: {} },
      resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
      allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    if (!machine.launch) throw new Error('Expected the authored launch');
    const input = ManagedMachineActionInputSchemasV1[actionId].parse(actionId === 'machines.provisioners.check'
      ? { homeId, controller, contribution: machine.launch.provider }
      : actionId === 'machines.managed.acquire' ? { enrollmentIdentity: { kind: 'existingUser', role: 'personal' }, selection: { kind: 'one-off', homeId, controller,
        launch: machine.launch, retention: machine.retention, wakeOnAcceptedMessage: false } } : { homeId, managedId: machine.id });
    const target = { kind: 'machine' as const, machineId: controller.machineId };
    const proofRequests: unknown[] = [];
    const paths: string[] = [];
    let storedApproval: Readonly<{ id: string; dataEncryptionKey: string; request: ReturnType<typeof StoredApprovalRequestSchema.parse> }> | undefined;
    // Only Home HTTP is substituted. The source owner, original proof signer,
    // shared Action policy, registry, custody and native invocation remain real.
    const readRejectedApproval = (artifactId: string) => {
      if (storedApproval && artifactId === storedApproval.id) {
        const original = storedApproval.request;
        const rejected = StoredApprovalRequestSchema.parse({ ...original, status: 'rejected', updatedAtMs: original.updatedAtMs + 1,
          decision: { kind: 'reject', decidedAtMs: original.updatedAtMs + 1 } });
        return { id: storedApproval.id, dataEncryptionKey: storedApproval.dataEncryptionKey,
          ownerAccountId: 'source-account', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
          headerVersion: 2, bodyVersion: 2, seq: 2, createdAt: original.createdAtMs, updatedAt: rejected.updatedAtMs,
          header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(rejected, { legacyServerId: configuration.activeServerId })),
          body: encodePlainArtifactStoredContent({ body: JSON.stringify(rejected) }) };
      }
      return null;
    };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 0 } };
      if (path === '/v1/account/profile') return { status: 200, data: AccountProfileResponseSchema.parse({ id: 'source-account' }) };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path.startsWith('/v1/artifacts/')) {
        const artifact = readRejectedApproval(path.split('/').at(-1)!);
        return artifact ? { status: 200, data: artifact } : { status: 404, data: { error: 'not_found' } };
      }
      return String(url).endsWith('/v2/account/settings') ? { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } }
        : { status: 200, data: { session: ownedSessionRecord({}, credentials.token) } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected HTTP object body');
      const path = new URL(String(url)).pathname;
      paths.push(path);
      if (path === '/v1/artifacts/read') return artifactReadResponse(body, readRejectedApproval);
      if (path.endsWith('/execution-authorization')) {
        expect(config?.headers).toMatchObject({ Authorization: `Bearer ${credentials.token}` });
        const request = ExternalActionRequestEnvelopeV1Schema.parse(Reflect.get(body, 'envelope'));
        proofRequests.push(body);
        return { status: 200, data: { v: 1, token: 'source-home-proof', binding: {
          accountId: 'source-account', custodianAccountId, authentication: { kind: 'account', tokenEpoch: 0 },
          serverIdentityId: homeId, ...controller, installationId: controller.installationId,
          actionId, requestId: operation.requestId, target, accountEncryptionMode: 'plain',
          sessionActionOrigin: Reflect.get(body, 'sessionActionOrigin'), sessionActionSource: source,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request),
        } } };
      }
      if (path === '/v2/sessions/lookup-by-tags') return { status: 200,
        data: { sessions: [ownedSessionRecord()] } };
      if (path.endsWith('/verify')) {
        const signature = config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
        expect(typeof signature).toBe('string');
        const signed = { authorizationToken: 'source-home-proof', effectActionId: actionId, target,
          installationId: controller.installationId, requestId: operation.requestId, method: 'POST', path, body,
          signature: String(signature) };
        expect(verifyExternalActionMachineRequestV1({ ...signed, publicKey: keys.publicKey })).toBe(true);
        if (delivery !== 'local') expect(verifyExternalActionMachineRequestV1({ ...signed, publicKey: sourceKeys.publicKey })).toBe(false);
        return { status: 200, data: { ok: true } };
      }
      if (path === '/v1/artifacts') {
        const content = decodePlainArtifactStoredContent(String(Reflect.get(body, 'body')));
        const request = StoredApprovalRequestSchema.parse(JSON.parse(String(content && typeof content === 'object' ? Reflect.get(content, 'body') : null)));
        storedApproval = { id: String(Reflect.get(body, 'id')), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, request };
        return { status: 200, data: { id: storedApproval.id, headerVersion: 1, bodyVersion: 1 } };
      }
      if (path.endsWith('/admit')) return { status: 200, data: { machine, replayed: true } };
      if (path.endsWith('/actions/get')) return { status: 200, data: machine };
      if (delivery !== 'local' && /\/(?:context|current|report)$/.test(path)) {
        expect(config?.headers).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: 'source-home-proof' });
      }
      if (path.endsWith('/context')) return { status: 200, data: { machine, requestId: operation.requestId } };
      if (path.endsWith('/report')) machine = ManagedMachineV1Schema.parse({ ...machine, observation: Reflect.get(body, 'observation') });
      if (path.endsWith('/current') || path.endsWith('/report')) return { status: 200, data: { machine } };
      throw new Error(`Unexpected family source path ${path}`);
    });
    const unavailable = async (): Promise<never> => { throw new Error('Unexpected credential materialization'); };
    const providerAuthority = createManagedProviderOperationAuthority({ materializationBaseDir: tmpdir(),
      purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
        selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
        projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
      }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
      createRedactionLease: () => ({ add() {}, close() {} }),
    });
    const managedMachineAction = createDaemonManagedMachineActionAdapter({ credentials: receiverCredentials, machineId: controller.machineId,
      serverBaseUrl: serverHttpBaseUrl, serverId: configuration.activeServerId,
      installationIdentity: { installationId: controller.installationId, privateKey: keys.secretKey },
      managedProviderOperationAuthority: providerAuthority,
      resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
        serverUrl: serverHttpBaseUrl, resolveCurrentMachineId: () => controller.machineId }),
      acquireRuntimeRegistryLease: async () => ({ registry: native.runtimeRegistry, source: 'active', durableRevision: 1, release: async () => {} }),
    });
    const createReceiverExecutor = (account: typeof receiverCredentials) => createCliActionExecutorFromCredentials({ credentials: account,
      serverId: configuration.activeServerId,
      serverApiUrl: serverHttpBaseUrl, serverIdentityId: homeId, externalActionMachineRequestPrivateKey: keys.secretKey,
      externalActionMachineInstallationId: controller.installationId, managedMachineAction, pluginActionExecutionOwner: 'current_process' });
    const executor = createReceiverExecutor(receiverCredentials);
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission(credentials.token), serverId: configuration.activeServerId, serverHttpBaseUrl, token: credentials.token,
      prepareExternalActionAuthorization: async admission => {
        const authorization = await prepareExternalActionRequesterAccountAuthorization({ actionId, input, requestId: operation.requestId,
          target, machineId: controller.machineId, sourceMachineId: source.machineId, accountId: 'source-account',
          accountEncryptionMode: 'plain', tokenEpochHint: 0, token: credentials.token,
          serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl,
          installationId: source.installationId, privateKey: sourceKeys.secretKey, sessionActionOrigin: admission.sessionActionOrigin,
          isCurrent: admission.isCallerCurrent, signal: admission.authority.signal });
        return authorization ? { authorization, target } : null;
      }, createExecutor: () => delivery === 'local' ? executor : { prepare: (...args) => executor.prepare(...args), execute: async (_id, actionInput, context) => {
        const rpc = new RpcHandlerManager({ scopePrefix: controller.machineId, localMachineId: controller.machineId,
          encryptionMode: 'plain', logger: () => {}, authorizeRequest: async () => ({ ok: true }),
          // The receiving Machine opens the guest's own sign-in with its installation key and works as them.
          prepareRequesterAccountContext: async ({ authorization: root, purpose, signal }) => prepareRequesterAccountActionContext({
            authorization: root, purpose: purpose ?? { kind: 'external_action' }, ...controller,
            installationPrivateKey: keys.secretKey, serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl,
            ownCredentials: receiverCredentials, isCurrent: async () => true, signal,
            createExecutor: () => createReceiverExecutor(credentials) }) });
        registerActionSpecRpcHandlers({ rpcHandlerManager: rpc,
          actionIds: [actionId], targetMachineId: controller.machineId, actionExecutor: executor,
          ...(actionId === 'machines.managed.acquire' ? { observeExecution: request =>
            createHostActionOperationRuntime({ machineId: controller.machineId, serverId: configuration.activeServerId,
              custodyBinding: { serverId: configuration.activeServerId, installationId: controller.installationId },
              resolveAccountId: async () => custodianAccountId })
              .observeExecution(request) } : {}) });
        // Private producer callbacks do not ride the existing socket wire.
        const authorization = context?.externalActionExecutionAuthorization;
        if (!authorization) throw new Error('Missing original source proof');
        const params = { v: 1, kind: 'targeted_action_rpc', target, input: actionInput };
        const root = ExternalActionExecutionAuthorizationV1Schema.parse(JSON.parse(JSON.stringify(authorization)));
        const wireAuthorization = delivery === 'foreign-custodian-rpc' ? sealExternalActionRequesterAccountContextV1({
          authorization: root, credentials: { token: credentials.token }, purpose: { kind: 'machine_rpc', method: actionId, params },
          ...installationRecipientFixture(keys), randomBytes: nacl.randomBytes }) : root;
        const result = await rpc.handleRequest({ method: `${controller.machineId}:${actionId}`,
          params,
          requestId: 'home-relay-correlation', callerAuthority: 'account_automation',
          sessionActionOrigin: authorization.binding.sessionActionOrigin,
          callerInputAuthorization: wireAuthorization,
          machineAdmission: { actorAccountId: 'source-account', custodianAccountId, ...controller,
            role: 'manage', encryptionMode: 'plain' },
        });
        return { ok: true, result };
      } },
    });
    const result = await execute({ ...operation, actionId, input, surface }, { sessionId: 'bob-session', isCurrent: async () => true });
    // The owner's waived approval is not the guest's: the guest is asked, and nothing runs before they answer.
    if (actionId === 'machines.managed.acquire') {
      expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId,
        artifactId: storedApproval?.id } });
      const approval = storedApproval?.request;
      if (!approval || approval.v !== 2 || !approval.executionOriginV1.externalActionInputSignature) throw new Error('Missing signed receiver approval');
      expect(approval.executionOriginV1).toMatchObject({ accountId: 'source-account', machineId: controller.machineId,
        caller: operation.witness.agentStartCaller, externalActionExecutionAuthorization: { binding: { sessionActionSource: source } } });
      const signed = { authorizationToken: 'source-home-proof', actionId, input: approval.actionArgs, target,
        signature: approval.executionOriginV1.externalActionInputSignature };
      expect(verifyExternalActionApprovalInputV1({ ...signed, publicKey: keys.publicKey })).toBe(true);
      expect(verifyExternalActionApprovalInputV1({ ...signed, publicKey: sourceKeys.publicKey })).toBe(false);
      expect(native.effects()).toBe(0);
      expect(paths.some(path => /\/(?:admit|submit|enrollment-context)$/.test(path))).toBe(false);
      return;
    }
    expect(result, JSON.stringify(result)).toEqual({ ok: true, result: ManagedMachineActionOutputSchemasV1[actionId].parse(
      actionId === 'machines.provisioners.check' ? { available: true } : { machine }) });
    expect(proofRequests).toEqual([expect.objectContaining({ sessionActionOrigin: expect.objectContaining({
      caller: operation.witness.agentStartCaller, sourceTurnId: operation.witness.turnId, requestId: operation.requestId,
    }), installationProof: expect.any(Object) })]);
    expect(native.effects()).toBe(1);
    expect(paths.some(path => /\/(?:admit|submit|enrollment-context)$/.test(path))).toBe(false);
    if (actionId === 'machines.managed.inspect') expect(machine.observation).toEqual({ observedAt: 0, availability: 'present' });
  });

  it('reaches the canonical handoff Action with its actual original Session witness and Home-issued root instead of upgrading to human authority', async () => {
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(31));
    const target = { kind: 'machine' as const, machineId: 'source-machine' };
    const handoff: Operation = { ...operation, actionId: 'session.handoff',
      input: { sessionId: 'bob-session', targetMachineId: 'target-machine', targetPath: '/target' } };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      // Home names the destination Machine of the handoff.
      if (path === '/v1/machines/target-machine') return { status: 200, data: { machine: MachinePublishedRowV1Schema.parse({
        id: 'target-machine', kind: 'persistent', managedMachineRef: null, active: true, revokedAt: null, replacedByMachineId: null,
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0, storageMode: 'plain',
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }) } };
      return { status: 200, data: { session: ownedSessionRecord() } };
    });
    const network = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (String(url).endsWith('/verify')) return { status: 200, data: { ok: true } };
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      expect(request.envelope.handoffAdmission).toEqual({ sessionId: 'bob-session',
        sourceMachineId: 'source-machine', targetMachineId: 'target-machine' });
      return { status: 200, data: { v: 1, token: 'home-issued-handoff-root', binding: {
        accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 7 }, serverIdentityId: 'srv_home',
        machineId: target.machineId, custodianAccountId: 'alice', installationId: 'source-installation',
        actionId: handoff.actionId, requestId: handoff.requestId, target, accountEncryptionMode: 'plain',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        sessionActionOrigin: request.sessionActionOrigin,
        sessionActionSource: { machineId: target.machineId, installationId: 'source-installation' },
        handoffAdmission: { sessionId: 'bob-session', sourceMachineId: target.machineId, targetMachineId: 'target-machine',
          sourceInstallationId: 'source-installation', targetInstallationId: 'target-installation' },
      } } };
    });
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('bob-session-token'), serverId: 'bob-profile',
      serverHttpBaseUrl: 'https://bob-home.test', token: 'bob-session-token',
      prepareExternalActionAuthorization: async ({ sessionActionOrigin }) => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: handoff.requestId,
          target, input: handoff.input, handoffAdmission: { sessionId: 'bob-session', sourceMachineId: target.machineId,
            targetMachineId: 'target-machine' } });
        const minted = await mintExternalActionExecutionAuthorization({ actionId: handoff.actionId, envelope,
          machineId: target.machineId, pat: 'bob-session-token', serverHttpBaseUrl: 'https://bob-home.test',
          sessionActionOrigin, sessionActionSource: { machineId: target.machineId, installationId: 'source-installation' },
          installationProof: signMachineInstallationProof({ privateKey: keys.secretKey, payload: {
            version: 1, accountId: 'bob', machineId: target.machineId, installationId: 'source-installation',
            externalActionOrigin: { homeId: 'srv_home', actionId: handoff.actionId, requestId: handoff.requestId,
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin: sessionActionOrigin },
          } }) });
        // The installed Session preparer attaches the requester's Home reads after minting.
        const authorization = minted.ok ? await projectExternalActionRequesterHttpAuthorization({ authorization: minted.authorization,
          serverId: 'bob-profile', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://bob-home.test',
          target, installationId: 'source-installation', privateKey: keys.secretKey }) : null;
        return authorization ? { authorization, target } : null;
      },
      createExecutor: () => createActionExecutor({
        ...createCliActionDeps({ token: 'bob-session-token', credentials: { token: 'bob-session-token', encryption: null },
          serverId: 'bob-profile', serverHttpBaseUrl: 'https://bob-home.test', sessionId: '', mode: 'plain', ctx: null }),
        actionAutomations: createEmptyActionAutomationPort('bob'),
        // Machine RPC delivery is the genuine effect boundary.
        sessionHandoffStart: async () => ({ ok: false, errorCode: 'handoff_owner_reached', error: 'handoff_owner_reached' }),
      }),
    });
    expect(await execute(handoff, { sessionId: 'bob-session', isCurrent: async () => true }))
      .toMatchObject({ ok: false, errorCode: 'handoff_owner_reached' });
    expect(network).toHaveBeenCalled();
  });

  it.each([[404, 'preset_not_found'], [403, 'permission_denied']] as const)(
    'preserves a preset placement refusal from Home (HTTP %i)', async (status, code) => {
      vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: ownedSessionRecord() } });
      const readPreset = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
        expect(new URL(String(url)).pathname).toBe('/v1/machines/presets/get');
        expect(body).toEqual({ homeId: 'srv_home', id: 'chosen-preset' });
        expect(options?.headers?.Authorization).toBe('Bearer alice-daemon-token');
        return { status, data: { kind: 'refused', code } };
      });
      const prepare = vi.fn(async () => { throw new Error('A refused preset cannot be placed'); });
      const harness = createHarness(prepare);
      const acquire: Operation = { ...operation, actionId: 'machines.managed.acquire', input: {
        selection: { kind: 'preset', homeId: 'srv_home', id: 'chosen-preset', revision: 1 },
        agentStart: { creationKey: 'first-message', directory: { kind: 'managed' },
          agentTarget: { kind: 'agent', identity: { pluginId: 'fixture.agent', localId: 'agent' } } },
      } };
      expect(await harness.execute(acquire, { sessionId: 'bob-session', isCurrent: async () => true }))
        .toMatchObject({ ok: false, errorCode: code });
      expect(readPreset).toHaveBeenCalledOnce();
      expect(prepare).not.toHaveBeenCalled();
    });

  it('refuses the originating Account creation preference before minting its managed Action proof', async () => {
    const serverHttpBaseUrl = 'https://source-home.test';
    const token = 'source-account-token';
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({ managedMachineCreationEnabled: false }),
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey({ token: token })) });
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { session: ownedSessionRecord() } });
    const network = vi.spyOn(axios, 'post');
    const admitted: string[] = [];
    const acquire: Operation = { ...operation, actionId: 'machines.managed.acquire', input: { enrollmentIdentity: { kind: 'existingUser', role: 'personal' }, selection: {
      kind: 'one-off', homeId: 'srv_home', controller: { machineId: 'source-machine', installationId: 'installation' },
      launch: { provider: { pluginId: 'compute.example', localId: 'vm' }, schemaVersion: 1, name: 'guest', choices: {} },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    } } };
    const target = { kind: 'machine' as const, machineId: 'source-machine' };
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission(token), serverId: 'source-profile', serverHttpBaseUrl, token,
      prepareExternalActionAuthorization: async () => {
        const minted = await mintExternalActionExecutionAuthorization({ actionId: acquire.actionId, machineId: target.machineId,
          envelope: ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: acquire.requestId, target, input: acquire.input }),
          pat: token, serverHttpBaseUrl });
        return minted.ok ? { authorization: minted.authorization, target } : null;
      },
      createExecutor: () => createActionExecutor({ ...createCliActionDeps({ token, sessionId: '', mode: 'plain', ctx: null }),
        // Durable acquisition is the effect boundary, not an admission mock.
        managedMachineAction: async ({ actionId }) => { admitted.push(actionId); return { managedId: 'managed' }; },
      }),
    });
    expect(await execute(acquire, { sessionId: 'bob-session', isCurrent: async () => true }))
      .toEqual({ ok: false, errorCode: 'creation_disabled', error: 'creation_disabled' });
    expect(network).not.toHaveBeenCalled();
    expect(admitted).toEqual([]);
  });

  it('carries requester Home authorization with the locally resolved Session origin into Account effects', async () => {
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(7));
    const target = { kind: 'machine' as const, machineId: 'alice-machine' };
    const automationToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.signature`;
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: operation.requestId, target, input: operation.input });
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { session: ownedSessionRecord() } });
    vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
      expect(url).toBe(`https://bob-home.test${AUTOMATION_ACTION_INDEX_HTTP_PATH_V1}`);
      return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
    });
    const network = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      if (String(url).endsWith('/verify')) return { status: 200, data: { ok: true } };
      expect(config?.headers).toMatchObject({ Authorization: 'Bearer bob-session-token' });
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      return { status: 200, data: { v: 1, token: 'bob-home-proof', binding: {
        accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 4 }, serverIdentityId: 'bob-home',
        machineId: target.machineId, custodianAccountId: 'alice', installationId: 'alice-installation',
        actionId: operation.actionId, requestId: operation.requestId, target, accountEncryptionMode: 'plain',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        sessionActionOrigin: { ...request.sessionActionOrigin, sourceTurnId: 'different-turn' },
        sessionActionSource: { machineId: target.machineId, installationId: 'alice-installation' },
      } } };
    });
    let delivered = 0;
    let deliveredOrigins: readonly (string | undefined)[] = [];
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('bob-session-token'),
      serverId: 'bob-profile', serverHttpBaseUrl: 'https://bob-home.test', token: 'bob-session-token',
      ...{ prepareExternalActionAuthorization: async ({ sessionActionOrigin }) => {
        const minted = await mintExternalActionExecutionAuthorization({ actionId: operation.actionId, envelope,
          machineId: target.machineId, pat: 'bob-session-token', serverHttpBaseUrl: 'https://bob-home.test', sessionActionOrigin,
          sessionActionSource: { machineId: target.machineId, installationId: 'alice-installation' },
          installationProof: signMachineInstallationProof({ privateKey: installation.secretKey, payload: {
            version: 1, accountId: 'bob', machineId: target.machineId, installationId: 'alice-installation',
            externalActionOrigin: { homeId: 'bob-home', actionId: operation.actionId,
              requestId: operation.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
              origin: sessionActionOrigin },
          } }) });
        if (!minted.ok) return null;
        const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: minted.authorization,
          serverId: 'bob-profile', serverIdentityId: 'bob-home', serverHttpBaseUrl: 'https://bob-home.test',
          target, installationId: 'alice-installation', privateKey: installation.secretKey });
        return authorization ? { authorization, target, verifyMachineAdmissionCurrent: async () => true } : null;
      } },
      createExecutor: () => createActionExecutor({
        ...createCliActionDeps({ token: automationToken, credentials: { token: automationToken, encryption: null },
          serverId: 'bob-profile', serverHttpBaseUrl: 'https://bob-home.test', sessionId: '', mode: 'plain', ctx: null }),
        notificationsNotifyMe: async (_input, context) => {
          deliveredOrigins = ['sessionActionOrigin' in context
              ? SessionActionRpcOriginV1Schema.parse(context.sessionActionOrigin).sourceTurnId : undefined,
            context.externalActionExecutionAuthorization?.binding.sessionActionOrigin?.sourceTurnId];
          const headers = await context.externalActionExecutionAuthorization?.requesterHttpProjection?.createRequestHeaders({
            effectActionId: operation.actionId, method: 'POST', path: '/v1/projects/account-rows/list', body: {},
          });
          if (headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'bob-home-proof') delivered += 1;
          return { attemptedChannels: 1, deliveredChannels: delivered };
        },
      }),
    });
    expect(await execute(operation, { sessionId: 'bob-session', isCurrent: async () => true }))
      .toEqual({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1 } });
    expect(delivered).toBe(1);
    expect(deliveredOrigins).toEqual([operation.witness.turnId, 'different-turn']);
    expect(network).toHaveBeenCalled();
  });

  it.each(['recipient', 'missing'] as const)('refuses a %s Session before using the daemon Account', async (kind) => {
    vi.spyOn(axios, 'get').mockResolvedValue(kind === 'missing'
      ? { status: 404, data: {} }
      : { status: 200, data: { session: createSessionRecordFixture({ id: 'bob-session',
          share: { accessLevel: 'admin', canApprovePermissions: true } }) } });
    const harness = createHarness();
    const channelOperation: Operation = { ...operation, witness: { ...operation.witness,
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default', sourceAuthority: {
        kind: 'mediatedExternal', mediatorPluginId: 'happier.channels', sourceRef: 'channels:binding:shared', sourceRevisionOrEpoch: '1:1',
        admittedPermissionCeiling: 'default', remoteApprovalMaxScope: 'off', approvalProfileId: null,
      } },
    } };
    expect(await harness.execute(channelOperation, { sessionId: 'bob-session', isCurrent: async () => true, signal: new AbortController().signal }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable', details: {
        reason: kind === 'missing' ? 'session_owner_missing' : 'session_not_owner',
      } });
    expect(harness.delivered).toEqual([]);
  });

  it('signs a mounted Team Usage child of a Session command with its own Home proof for the same requester', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { session: ownedSessionRecord() } });
    const target = { kind: 'machine' as const, machineId: 'alice-machine' };
    const signed: string[] = [];
    const leafProofs: Array<Readonly<{ rootActionId?: string; accountId?: string; caller?: unknown }>> = [];
    const query = { resourceId: 'resource-1', startMs: 1, endMs: 2, granularity: 'day', costMode: 'auto' };
    let child: unknown;
    let foreign: unknown;
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('alice-daemon-token'),
      serverId: 'alice-home', serverHttpBaseUrl: 'https://alice-home.test', token: 'alice-daemon-token',
      // The Home signer is the boundary: it signs exactly the requested Action for Bob's Session origin.
      prepareExternalActionAuthorization: async ({ operation: action, sessionActionOrigin }) => {
        signed.push(action.actionId);
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: action.requestId, target, input: action.input });
        return { target, authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `proof:${action.actionId}`, binding: {
          accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 4 }, serverIdentityId: 'alice-home',
          machineId: target.machineId, custodianAccountId: 'alice', installationId: 'alice-installation',
          actionId: action.actionId, requestId: action.requestId, target, accountEncryptionMode: 'plain',
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), sessionActionOrigin,
          sessionActionSource: { machineId: target.machineId, installationId: 'alice-installation' },
        } }) };
      },
      createExecutor: () => createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        // Bob has no before-Action automations; the admitted effect still settles that owner.
        actionAutomations: createEmptyActionAutomationPort('bob'),
        // Home's signed HTTP boundary verifies the effect against the presented proof's root Action.
        homeDomainAction: async ({ context }) => {
          leafProofs.push({ rootActionId: context?.externalActionExecutionAuthorization?.binding.actionId,
            accountId: context?.externalActionExecutionAuthorization?.binding.accountId, caller: context?.actionCaller });
          const tokens = { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 2 };
          const totals = { eventCount: 1, requestCount: 1, tokens, cost: { reportedUsd: 0, estimatedUsd: 1, effectiveUsd: 1, currency: 'USD' } };
          return { v: 1, totals, series: [], breakdown: [], limits: [], nextCursor: null, coverage: { requestAdmissionCount: 1,
            agentObservationCount: 1, externalTerminalObservationCount: 0, directRecordedUseOnly: false,
            requestCountCoverage: 'complete', tokenCoverage: 'complete', costCoverage: 'complete', unobservedExternalRequestCount: 0 } };
        },
        clientActionExecute: createClientActionReverseDispatcher(() => ({
          hasConnectedClientRpcHandler: () => true,
          // Bob's App runs the mounted period command and returns its declared Usage read.
          callConnectedClientRpc: async (_method, _payload, options) => {
            options.onIssued();
            const request = { v: 1, parentRequestId: operation.requestId, sessionId: 'bob-session',
              actionId: 'teams.credentials.usage.query', input: query };
            const admittedBy = (actorAccountId: string) => ({ machineAdmission: { actorAccountId, custodianAccountId: 'alice',
              machineId: target.machineId, installationId: 'alice-installation', role: 'manage', encryptionMode: 'e2ee' } });
            // Another Team member's App cannot spend Bob's pending command.
            foreign = await executeAdmittedClientActionChild(request, admittedBy('carol'));
            child = await executeAdmittedClientActionChild(request, admittedBy('bob'));
            return { ok: true, result: child };
          },
        })),
      }),
    });
    // A screen Action reaches the App only for a message its own person sent, so the turn names the requester.
    await execute({ ...operation, actionId: 'ui.current_context.command.invoke', input: { commandId: 'period-today' },
      witness: { ...operation.witness, actionRequestAttributionV1: { requestRef: operation.witness.inputId,
        requester: { serverId: 'alice-home', accountId: 'bob' }, persona: { serverId: 'alice-home', sessionId: 'bob-session' }, origin: null } } },
      { sessionId: 'bob-session', isCurrent: async () => true });
    expect(leafProofs).toEqual([{ rootActionId: 'teams.credentials.usage.query', accountId: 'bob',
      caller: operation.witness.agentStartCaller }]);
    expect(signed).toEqual(['ui.current_context.command.invoke', 'teams.credentials.usage.query']);
    expect(child).toMatchObject({ v: 1, execution: { ok: true, result: { v: 1, nextCursor: null } } });
    expect(foreign).toEqual({ v: 1, execution: { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' } });
  });

  it('diagnoses a refused client Action proof without disclosing its input or credentials', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { session: ownedSessionRecord() } });
    // File logging and authenticated Home reads are genuine system boundaries.
    const logged = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    const network = vi.spyOn(axios, 'post').mockResolvedValue({ status: 403, data: {} });
    const execute = createDaemonSessionAccountActionExecutor({ ...plainSessionAdmission('private-daemon-token'), serverId: 'alice-home',
      serverHttpBaseUrl: 'https://alice-home.test', token: 'private-daemon-token',
      prepareExternalActionAuthorization: async ({ operation: action, sessionActionOrigin }) => {
        const target = { kind: 'machine' as const, machineId: 'source-machine' };
        const minted = await mintExternalActionExecutionAuthorization({ actionId: action.actionId,
          envelope: ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: action.requestId, target, input: action.input }),
          machineId: target.machineId, pat: 'private-daemon-token', serverHttpBaseUrl: 'https://alice-home.test', sessionActionOrigin });
        return minted.ok ? { authorization: minted.authorization, target } : null;
      },
      createExecutor: () => createActionExecutor(createCliActionDeps({ token: 'private-daemon-token', sessionId: '', mode: 'plain', ctx: null })),
    });
    const search: Operation = { ...operation, actionId: 'search.conversations', input: {
      query: { v: 1, query: 'private-query', scope: { type: 'global' }, mode: 'hints' },
      machineIds: ['source-machine'], mode: 'indexed',
    } };
    expect(await execute(search, { sessionId: 'bob-session', isCurrent: async () => true }))
      .toMatchObject({ ok: false, errorCode: 'action_forbidden', details: { reason: 'external_authorization_refused',
        phase: 'session.authorization.preparation', requiredFact: 'session_authorization_preparation', remedy: expect.any(String) } });
    expect(logged.mock.calls.filter(([message]) => message === '[Session Account Action] Refused')).toEqual([[expect.any(String), {
      actionId: search.actionId, sessionId: 'bob-session', requestId: search.requestId,
      turnId: operation.witness.turnId, reason: 'external_authorization_refused', elapsedSubphasesMs: {},
    }]]);
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/private-query|private-daemon-token/);
    expect(network).toHaveBeenCalled();
  });

  it('admits the Session owner once per Action and applies a changed owner at the next admission', async () => {
    const read = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { session: ownedSessionRecord() } });
    const preparedCurrentness: boolean[] = [];
    // The installed preparer consults caller currentness before and after its
    // Home reads and again at the mint; none of these is a new admission.
    const harness = createHarness(async ({ isCallerCurrent }) => {
      preparedCurrentness.push(await isCallerCurrent(), await isCallerCurrent(), await isCallerCurrent());
      return undefined;
    });
    let live = true;
    const authority = { sessionId: 'bob-session', isCurrent: async () => live };
    expect(await harness.execute(operation, authority))
      .toMatchObject({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1 } });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('https://alice-home.test/v2/sessions/bob-session',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer alice-daemon-token' }) }));
    expect(preparedCurrentness).toEqual([true, true, true]);
    // Within the admitted Action, currentness is local custody and cancellation.
    read.mockResolvedValue({ status: 404, data: {} });
    expect(await harness.isCallerCurrent()).toBe(true);
    live = false;
    expect(await harness.isCallerCurrent()).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    // The withdrawn owner projection is refused at the next Action admission.
    live = true;
    expect(await harness.execute(operation, authority))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'session_owner_missing' } });
    expect(read).toHaveBeenCalledTimes(2);
    expect(harness.delivered).toHaveLength(1);
  });

  it('preserves each admitted requester at the real daemon Action effect while keeping owner credentials', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { session: ownedSessionRecord() } });
    const harness = createHarness();
    for (const accountId of ['bob', 'carol']) {
      const actionRequestAttributionV1 = { requestRef: `${accountId}-input`,
        requester: { serverId: 'alice-home', accountId },
        persona: { serverId: 'alice-home', sessionId: 'bob-session' }, origin: null };
      const input = { ...operation, requestId: `${accountId}-action`, witness: {
        ...operation.witness, inputId: `${accountId}-input`, actionRequestAttributionV1,
      } };
      expect(await harness.execute(input, { sessionId: 'bob-session', isCurrent: async () => true }))
        .toMatchObject({ ok: true });
    }
    expect(harness.delivered).toMatchObject(['bob', 'carol'].map(accountId => ({ context: {
      authority: 'account_automation', serverId: 'alice-home',
      actionRequestAttributionV1: { requestRef: `${accountId}-input`, requester: { accountId },
        persona: { sessionId: 'bob-session' } },
    } })));
  });

  it('refuses retired runtime custody before reading the Account or delivering', async () => {
    const read = vi.spyOn(axios, 'get');
    const harness = createHarness();
    expect(await harness.execute(operation, { sessionId: 'bob-session', isCurrent: async () => false }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'runtime_authority_unavailable' } });
    expect(read).not.toHaveBeenCalled();
    expect(harness.delivered).toEqual([]);
  });

  it('refuses custody retired while the authenticated owner read is pending', async () => {
    let live = true;
    vi.spyOn(axios, 'get').mockImplementation(async () => {
      live = false;
      return { status: 200, data: { session: ownedSessionRecord() } };
    });
    const harness = createHarness();
    expect(await harness.execute(operation, { sessionId: 'bob-session', isCurrent: async () => live }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'runtime_authority_unavailable' } });
    expect(harness.delivered).toEqual([]);
  });

  it('preserves target_unavailable when cancellation arrives during the initial custody check', async () => {
    const controller = new AbortController();
    const harness = createHarness();
    expect(await harness.execute(operation, { sessionId: 'bob-session', signal: controller.signal,
      isCurrent: async () => { controller.abort(); return false; } }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'runtime_authority_unavailable' } });
    expect(harness.delivered).toEqual([]);
  });
});
