import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { verifyMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { signExternalActionApprovalInputV1, verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationKeysAnswerFixture, installationRecipientAnswerFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { createCommittedContributedActionDefinitionLister, createCommittedContributedActionSchemaReader,
  createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalRequestV2Schema, resolveApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ACTION_INVOKE_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { keepRunFollowUpContent, takeRunFollowUpContent } from '@/daemon/workflows/runFollowUpContent';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import * as machineRegistration from '@/daemon/machineIdentity/machineRegistrationStore';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { handleActionsCommand } from '@/cli/commands/actions';
import { cmdSessionActionsExecute } from '@/cli/commands/session/actions/execute';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import type { RpcHandler } from '@/api/rpc/types';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, parseExternalActionDaemonDispatchResult } from '@happier-dev/protocol/actions/externalActionApi';
import { readEmptyPlainArtifactListFixture, registerAccountHomeHttp, registerPlainArtifactRoutes } from './widgetApproval.testkit';
import Fastify from 'fastify';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import tweetnacl from 'tweetnacl';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, createActionExecutor, encodePlainArtifactStoredContent, ExecutionRunGetResponseSchema, materializeWorkflowAcceptedSnapshotV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1, sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, validateWorkflowDefinition, WorkflowActionFailureV1Schema, WorkflowRunRecipientCensusResponseV1Schema, WorkflowRunSummaryV1Schema, type ActionId } from '@happier-dev/protocol';
import {
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  type ActionExecutorContext,
} from '@happier-dev/protocol';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1, PluginInstallationManifestPublisherHeaderV1Schema,
  createPluginInstallationManifestPublisherSigningInputV1, stringifyPluginInstallationManifestCanonicalJsonV1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { createMachineInstallationIdentityFixture } from '../../../../../packages/tests/src/testkit/machineIdentity';
import * as installation from '@/daemon/identity/currentMachineInstallation';
import { createSessionAccountActionExecutor } from '@/mcp/runtime/createSessionAccountActionExecutor';
import { createDaemonSessionAccountActionExecutor } from '@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { configuration } from '@/configuration';
import { bindRequesterSessionCredentialScope, readStoredCredentials, readStoredCredentialsForServerId } from '@/persistence';
import { createRequesterSessionCredentialCustody, prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { acquireWorkflowRequesterCredentials } from '@/daemon/workflows/requesterCustody';
import { MachineAccessGrantsListResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createMachineAccessReadFixture } from '@/daemon/workflows/machineAccessRead.testkit';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { hashPrivateBearer } from '@/daemon/privateBearerFile';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority,
  removeAgentRuntimeDaemonServiceAuthorityIfOwned } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { AGENT_RUNTIME_DAEMON_SERVICES_PATH, AgentRuntimeDaemonServiceRequestV1Schema, AgentRuntimeDaemonServiceResponseV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { WorkflowActionInputSchemasV1, WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunInvocationIndexV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { HomeGovernanceGetInputV1Schema } from '@happier-dev/protocol/home/governance/actionsV1';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRecordV1Schema, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, readAccountRoleOverridesFromSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { createCliApprovalsArtifactStore } from './approvals/artifactStore';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { dispatchOriginalAccountAction, prepareExternalActionRequesterAccountAuthorization, projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema, bindExternalActionExecutionAuthorizationVerifyHttpPathV1, computeExternalActionRequestEnvelopeDigestV1, type ExternalActionTargetV1 } from '@happier-dev/protocol/actions';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowFinalResultStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY, AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailSchema, AutomationDefinitionReconcileRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { prepareApiTokenDeploymentAccountProjection, prepareRequesterAccountActionContext, projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { runCompiledActionCliCommand } from '@/cli/actions/executeCommand';
import { listCompiledActionCliCommands } from '@/cli/actions/compiledCommands';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { manifest as accountWorkflowStartManifest } from './accountWorkflowStart.testkit';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import * as runtimeLease from '@/plugins/runtime/reload/runtimeLease';
import { REVIEW_SETTLE_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_CONTINUATION_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { buildReviewStepsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';

const workflowAccountPersonToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 0,
  provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;

const processIdentity = vi.hoisted(() => vi.fn());
// The runner's OS process identity and daemon HTTP are external boundaries.
vi.mock('@/daemon/processIdentity', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/processIdentity')>(), readProcessIdentityByPid: processIdentity,
}));

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), request: vi.fn() }));
const signedRootAction = vi.hoisted(() => vi.fn());
const machineRpc = vi.hoisted(() => vi.fn());
const sessionRpc = vi.hoisted(() => vi.fn());
// Session RPC is the network boundary; keep execution-run service decoding real.
vi.mock('@/session/transport/rpc/sessionRpc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/sessionRpc')>(), callSessionRpc: sessionRpc,
}));

// Native machine RPC is an authenticated transport boundary; Workflow policy stays real.
vi.mock('@/session/transport/rpc/machineRpc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(),
  callMachineRpc: machineRpc,
  callExactMachineRpc: machineRpc,
}));

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default,
    get: http.get, post: http.post, put: http.put, delete: http.delete, request: http.request,
  } };
});

// The daemon control client is an authenticated HTTP boundary. Keep its
// request schema and surrounding client logic real; observe only dispatch.
vi.mock('@/daemon/externalActions/signedRootActionClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/externalActions/signedRootActionClient')>(),
  requestDaemonSignedRootActionExecution: signedRootAction,
}));

import { createCliActionDeps } from './createCliActionDeps';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { encodeBase64, encrypt } from '@/api/encryption';
import { wrapApiTokenEncryptionAccessV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { logger } from '@/ui/logger';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerExecutionRunHandlers } from '@/rpc/handlers/executionRuns';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createDeferred } from '@/testkit/async/deferred';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { DEFAULT_SESSION_AUTO_FOLLOW_PREFERENCES_V1, DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { createWorkflowCoordinator, type WorkflowStepExecutor } from '@/daemon/workflows/coordinator';
import { createInMemoryWorkflowCoordinatorStore } from '@/daemon/workflows/workflowCoordinator.testkit';
import { createAutomationAccountEncryptionMaterialSnapshotV1 } from '@/plugins/runtime/automations/automationAccountCurrentness';
import { prepareWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { createEncryptedWorkflowRunKeyCensusFixture } from '@/daemon/workflows/workflowRunStorage.testkit';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); });
afterAll(async () => {
  if (pluginReloadController.getState().activeRegistry) await pluginReloadController.shutdown();
});

describe('createCliActionDeps workflow boundary', () => {
  it('carries the Home Workflow switch refusal through CLI start and history', async () => {
    const serverUrl = 'https://workflows-off.test';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    const fetchImpl = vi.fn(async (url: unknown) => {
      expect(String(url)).toBe(`${serverUrl}/v1/features/authenticated`);
      return Response.json(FeaturesResponseSchema.parse({
        features: { automations: { enabled: true }, workflows: { enabled: false } },
        capabilities: {},
      }));
    });
    const executor = createActionExecutor(createCliActionDeps({
      token, credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
      sessionId: 'cli-global', mode: 'plain', ctx: null,
      resolveServerFeaturesSnapshot: () => fetchServerFeaturesSnapshot({ serverUrl, token, fetchImpl }),
    }));
    const context = { surface: 'cli', authority: 'present_user',
      externalActionTarget: { kind: 'machine', machineId: 'machine-1',
        project: { machineId: 'machine-1', directory: tmpdir() } },
    } as const;
    const refusal = { ok: false, errorCode: 'feature_disabled', error: 'Workflows are off on this Home' };
    const start = await executor.execute('workflow.run.start', {
      runId: '77777777-7777-4777-8777-777777777778',
      source: { kind: 'catalog', workflow: 'builtin:fresh-opinions' }, inputs: {},
    }, context);
    expect(fetchImpl).toHaveBeenCalled();
    expect.soft(start).toMatchObject(refusal);
    await expect(executor.execute('workflow.run.list', {}, context)).resolves.toMatchObject(refusal);
  });

  it('refuses a missing daemon runtime before Workflow materialization or storage', async () => {
    expect(pluginReloadController.getState().activeRegistry).toBeNull();
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null,
      credentialProvenance: 'stored_session' }, sessionId: 'cli-global', mode: 'plain', ctx: null,
      resolveServerFeaturesSnapshot: () => enabledFeatures });
    const beforeHttp = http.get.mock.calls.length + http.post.mock.calls.length + machineRpc.mock.calls.length;
    const result = await createActionExecutor(deps).execute('workflow.run.start', {
      runId: '77777777-7777-4777-8777-777777777778',
      source: { kind: 'catalog', workflow: 'builtin:fresh-opinions' },
      inputs: { question: 'Review this', participants: [
        { kind: 'session', session: { serverId: 'home', sessionId: 'a' } },
        { kind: 'session', session: { serverId: 'home', sessionId: 'b' } },
      ] },
    }, { surface: 'cli', authority: 'present_user', externalActionTarget: { kind: 'machine', machineId: 'machine-1',
      project: { machineId: 'machine-1', directory: tmpdir() } } });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false,
      errorCode: 'target_unavailable', details: { code: 'target_unavailable',
        reason: 'requester_runtime_unavailable', errorCode: 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE' } });
    expect(http.get.mock.calls.length + http.post.mock.calls.length + machineRpc.mock.calls.length).toBe(beforeHttp);
  });
  it.each([false, true, 'pressed'] as const)('starts a Full guest Workflow on its chosen Machine (answer=%s)', async (answer) => {
    expect(pluginReloadController.getState().activeRegistry).toBeNull();
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`;
    const target = { kind: 'machine', machineId: 'owner-machine',
      project: { machineId: 'owner-machine', directory: '/owner/work' } } as const;
    const input = {
      runId: '77777777-7777-4777-8777-777777777779',
      source: { kind: 'saved', definitionId: '77777777-7777-4777-8777-777777777780',
        revision: { headerVersion: 1, bodyVersion: 1 } },
      inputs: {},
    } as const;
    const disclosure = {
      disposition: 'ordinary_requester', accountId: 'guest', machineId: target.machineId,
      fullSignIn: true, selectedPurposeRuntimeAuth: true, hostCanInspectLocalProcess: true,
      effectiveAccessClass: 'full',
    } as const;
    const receivingResult = { ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' } as const;
    const executeOnMachine = vi.fn(async () => receivingResult);
    const confirm = vi.fn(async () => {
      expect(executeOnMachine).not.toHaveBeenCalled();
      return answer === true;
    });
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null,
      credentialProvenance: 'stored_session' }, sessionId: 'cli-global', mode: 'plain', ctx: null,
      resolveServerFeaturesSnapshot: () => enabledFeatures, requesterWorkflowStart: { disclosure, execute: executeOnMachine } });
    const result = await createActionExecutor({ ...deps, presentUserActionConfirmation: confirm }).execute('workflow.run.start',
      input, { surface: 'cli', authority: 'present_user', runtimeAccountId: 'guest',
        ...(answer === 'pressed' ? {} : { requesterReviewRequired: true }),
        externalActionTarget: target });

    if (answer === 'pressed') expect(confirm).not.toHaveBeenCalled();
    else expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      preview: expect.objectContaining({ requesterCredentialDisclosure: disclosure }),
    }));
    if (answer !== false) {
      expect(executeOnMachine).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input,
        context: expect.objectContaining({ externalActionTarget: target, runtimeAccountId: 'guest',
          ...(answer === true ? { presentUserConfirmation: expect.objectContaining({ actionId: 'workflow.run.start' }) } : {}) }) }));
      expect(result).toMatchObject(receivingResult);
    } else {
      expect(executeOnMachine).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    }
  });
  it.each([
    ...(['plain', 'e2ee'] as const).flatMap(mode => (['keyless', 'session', 'bare'] as const).flatMap(custody =>
      (['get', 'invocation', 'automatic'] as const).filter(read => custody !== 'bare' || read !== 'automatic')
        .map(read => ({ mode, custody, readInvocation: read === 'invocation', readAutomatic: read === 'automatic' })))),
    // The follow-up of a settled Run, after the token start that admitted it has ended.
    ...(['token start kept', 'token start ended'] as const).map(custody => ({ mode: 'e2ee' as const, custody, readInvocation: false, readAutomatic: false })),
  ])(
    'opens signed requester Workflow content only with its admitted custody ($mode, $custody, invocation=$readInvocation, automatic=$readAutomatic)', async ({ mode, custody, readInvocation, readAutomatic }) => {
    const channel = custody === 'session' ? await createRequesterCurrentnessSocketHarness() : null;
    onTestFinished(async () => { await channel?.close(); });
    const runId = '11111111-1111-4111-8111-111111111111';
    const recordId = '33333333-3333-4333-8333-333333333333';
    const rootId = '44444444-4444-4444-8444-444444444444';
    const followUp = custody === 'token start kept' || custody === 'token start ended';
    const actionId = followUp ? WORKFLOW_RUN_START_ACTION_ID_V1 : readAutomatic ? 'machines.command.run' : readInvocation ? 'workflow.run.invocations.get' : 'workflow.run.get';
    const machineId = 'machine-1';
    const home = 'https://keyless-workflow-requester.test';
    const identity = createMachineInstallationIdentityFixture();
    const privateKey = Buffer.from(identity.privateKeyBase64, 'base64url');
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'keyless-requester-root', binding: {
      accountId: 'requester', ...(followUp ? { principalId: 'requester', credentialId: '00000000-0000-4000-8000-000000000042',
        grant: API_TOKEN_FULL_GRANT_V1 } : { authentication: { kind: 'account', tokenEpoch: 1 } }), custodianAccountId: 'requester',
      serverIdentityId: 'requester-home', machineId, installationId: identity.installationId,
      actionId, requestId: 'requester-get', requestEnvelopeDigest: 'a'.repeat(43),
      accountEncryptionMode: mode, target: { kind: 'machine', machineId,
        ...(readAutomatic ? { project: { machineId, directory: '/repo' } } : {}) },
      ...(custody === 'session' || readAutomatic ? { sessionActionOrigin: {
        v: 1, caller: { kind: 'session', sessionId: 'discussion-session', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'discussion-turn', callerPermissionMode: 'default', causalPermissionAuthority: null,
        requestId: 'requester-get' }, sessionActionSource: { machineId, installationId: identity.installationId } } : {}),
    } });
    http.post.mockResolvedValue({ status: 200, data: { ok: true } });
    let authorization = custody === 'bare' ? root : await projectExternalActionRequesterHttpAuthorization({ authorization: root,
      serverId: 'requester-profile', serverIdentityId: 'requester-home', serverHttpBaseUrl: home,
      target: root.binding.target, installationId: identity.installationId, privateKey, isCurrent: async () => true });
    if (!authorization) throw new Error('signed_requester_projection_required');
    // A keyless request must refuse even when the foreign receiver can decrypt;
    // a Session request must use its own custody when the receiver cannot. A
    // bare root (no custody, no projection) must never borrow the receiver's
    // material, even when that material could open or seal the content.
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'installed-other-account' })).toString('base64url')}.signature`, encryption: { type: 'legacy' as const,
      secret: new Uint8Array(32).fill(custody === 'session' || followUp ? 19 : 20) } };
    const requesterCredentials = { token: 'admitted-requester-account', encryption: mode === 'plain' ? null
      : { type: 'legacy' as const, secret: new Uint8Array(32).fill(20) } };
    const material = createAutomationAccountEncryptionMaterialSnapshotV1({ ...requesterCredentials,
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(20) } });
    if (!material?.contentPublicKeyFingerprint) throw new Error('installed_material_fixture_required');
    const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint);
    const witness = mode === 'plain' ? { mode, version: 1, contentKeyFingerprint: null }
      : { mode, version: 1, contentKeyFingerprint };
    const randomBytes = (length: number) => new Uint8Array(length).fill(23);
    const census = witness.mode === 'e2ee' ? await createEncryptedWorkflowRunKeyCensusFixture({
      accountId: 'requester', runId, witness, recoverySecret: new Uint8Array(32).fill(20), randomBytes,
    }) : undefined;
    const preparedKey = await prepareWorkflowRunDataKeyV1({ accountId: 'requester', census,
      encryption: mode === 'plain' ? { kind: 'available', witness: { mode, version: 1, contentKeyFingerprint: null } }
        : { kind: 'available', witness: { mode, version: 1, contentKeyFingerprint }, material },
      randomBytes });
    const finalResult = { kind: 'happier.workflow-final-result.v1' as const,
      result: { kind: 'text' as const, value: 'Check passed' }, producerInvocation: { recordId } };
    const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
      ...(preparedKey.runCrypto.mode === 'e2ee'
        ? { ...preparedKey.runCrypto, randomBytes: (length: number) => new Uint8Array(length).fill(26) }
        : preparedKey.runCrypto), binding: { v: 1, purpose: 'final_result', accountId: 'requester', runId }, finalResult,
    }));
    const definition = validateWorkflowDefinition({ version: 1, blocks: [
      { kind: 'wait', id: 'review', document: { text: 'Requester review', references: [], attachments: [] } },
    ] }).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...(preparedKey.runCrypto.mode === 'e2ee'
        ? { ...preparedKey.runCrypto, randomBytes: (length: number) => new Uint8Array(length).fill(24) }
        : preparedKey.runCrypto),
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'requester', runId },
      acceptedSnapshot: { definition, authoredDefinition: definition, startedBy: 'user', workDepth: 0,
        metadata: null, frozenChildren: {}, materializedLeaves: [], source: { kind: 'inline' }, inputs: {}, machineId,
        executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      },
    }));
    const run = WorkflowRunSummaryV1Schema.parse({ id: runId, ownerAccountId: 'requester', sourceArtifactId: null,
      visibleTeamId: null, origin: { kind: 'direct' }, state: followUp ? 'failed' : readAutomatic ? 'succeeded' : 'cancelled', revision: 1, machineId,
      workflowCustodyState: 'settled', originDeliveryAckRevision: null, attentionRequired: false, failureUnseen: false,
      invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false,
        inspectExecution: false, disabledReasons: [] }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z' });
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: 'requester',
      encryptionMode: mode, access: 'owner', dataEncryptionKey: preparedKey.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null,
      callerDataEncryptionKey: preparedKey.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null,
      recipients: [], visibleTeamId: null, ownerAccountCurrentness: witness });
    const index = { id: recordId, runId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0', contentRevision: '0',
      lifecycle: 'cancelled', createdAt: run.createdAt, updatedAt: run.updatedAt };
    const progress = { kind: 'happier.workflow-progress.v1' as const, blockKind: 'wait' as const,
      invocationPath: { blockId: 'review', scope: [] }, attempt: '0', logicalInvocationRecordId: recordId };
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...(preparedKey.runCrypto.mode === 'e2ee'
        ? { ...preparedKey.runCrypto, randomBytes: (length: number) => new Uint8Array(length).fill(25) }
        : preparedKey.runCrypto),
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'requester', runId, recordId,
        sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0' }, progress,
    }));
    http.get.mockImplementation(async (url: string, options: { headers: Record<string, string> }) => {
      expect(url).toBe(`${home}/v1/account/encryption/currentness`);
      if (custody === 'session' && options.headers.Authorization === `Bearer ${requesterCredentials.token}`) {
        return { status: 200, data: { ...witness, signingKeyFingerprint: mode === 'plain' ? null : 'a'.repeat(64), updatedAt: 1 } };
      }
      expect(options.headers).not.toHaveProperty('Authorization');
      expect(options.headers).toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, root.token);
      if (readAutomatic) expect(verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: actionId,
        target: root.binding.target, installationId: identity.installationId, requestId: root.binding.requestId,
        method: 'GET', path: '/v1/account/encryption/currentness', publicKey: Buffer.from(readInstallationMlDsa65PublicKey({ privateKey: identity.privateKeyBase64 }), 'base64url'),
        signature: options.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]! })).toBe(true);
      return { status: 200, data: { ...witness, signingKeyFingerprint: mode === 'plain' ? null : 'a'.repeat(64), updatedAt: 1 } };
    });
    http.post.mockImplementation(async (url: string, body: Record<string, unknown>, options: { headers: Record<string, string> }) => {
      expect(url).toBe(`${home}/v3/automations/runs/workflow-storage`);
      if (readAutomatic) {
        if (options.headers.Authorization !== `Bearer ${requesterCredentials.token}`) {
          throw Object.assign(new Error('credential_scope_denied'), { response: { status: 403, data: { error: 'credential_scope_denied' } } });
        }
        expect(options.headers).not.toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER);
        if (body.operation === 'cancel') {
          run.state = 'cancelled';
          return { data: { run, intent: 'cancel_requested' } };
        }
        if (body.operation === 'wait') return { data: { observation: 'terminal', run, resultEnvelope, keyCensus } };
      } else {
        expect(options.headers).not.toHaveProperty('Authorization');
        expect(options.headers).toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, root.token);
      }
      if (body.operation === 'get') return { data: { run, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null, keyCensus } };
      if (readInvocation && body.operation === 'invocations.get') {
        expect(body.invocationId).toBe(recordId);
        return { data: { invocation: { index, contentEnvelope, parentRevision: 1 } } };
      }
      throw new Error(`unexpected_workflow_read:${String(body.operation)}`);
    });
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: 'cli-global', mode: 'plain', ctx: null,
      serverId: 'requester-profile', serverIdentityId: 'requester-home',
      serverHttpBaseUrl: readAutomatic ? 'https://installed-other-home.test' : home,
      externalActionMachineRequestPrivateKey: privateKey, externalActionMachineInstallationId: identity.installationId,
      resolveServerFeaturesSnapshot: () => enabledFeatures });
    if (custody === 'session') {
      // This is the same installed Session custody projection used by Discuss;
      // its Account material differs from the receiver's installed Account.
      authorization = await projectRequesterAccountActionAuthorization({ authorization,
        serverIdentityId: 'requester-home', bootstrap: { credentials: requesterCredentials,
          serverHttpBaseUrl: home, isCurrent: async () => true, getBoundSessionId: () => 'discussion-session',
          attribution: { serverId: 'requester-profile', accountId: 'requester', machineId,
            installationId: identity.installationId } } });
      if (!authorization) throw new Error('session_custody_projection_required');
    }
    if (followUp) {
      const copyRoot = (from: NonNullable<typeof authorization>) => Object.defineProperties({ ...from }, Object.getOwnPropertyDescriptors(from));
      const start = copyRoot(authorization);
      const request = new AbortController();
      const admitted = await prepareApiTokenDeploymentAccountProjection(start, request.signal,
        { openedOwnAccountRoot: { encryption: { type: 'legacy', secret: new Uint8Array(32).fill(20) } } });
      if (custody === 'token start kept') keepRunFollowUpContent(machineId, { runId, authorization: start,
        accepted: { machineId, definition: { ...definition, purpose: 'suite' } } });
      admitted?.dispose();
      request.abort();
      const kept = takeRunFollowUpContent(runId);
      onTestFinished(() => kept?.dispose());
      const opened = await kept?.open(runId, copyRoot(authorization));
      const searched = await deps.workflowAction!({ actionId: WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1,
        input: { runId, occurrences: [recordId] }, context: { surface: 'api', authority: 'account_automation',
          externalActionTarget: root.binding.target, externalActionExecutionAuthorization: opened?.authorization ?? start } });
      // The installed sign-in holds another key. An opened inline source is refused for what it is.
      expect(searched).toMatchObject(custody === 'token start kept' ? { ok: false, errorCode: 'source_unavailable' }
        : { ok: false, errorCode: 'content_unavailable', failureCause: { errorCode: 'encryption_material_unavailable' } });
      return;
    }
    const context = { surface: 'cli' as const, externalActionTarget: root.binding.target, externalActionExecutionAuthorization: authorization };
    const originalAuthorization = context.externalActionExecutionAuthorization;
    const check = { automationId: 'selected-automation', triggerId: AutomationTriggerIdSchema.parse('selected-trigger'), runId };
    const result = readAutomatic
      ? deps.actionAutomations!.wait!({ run: check, context })
      : readInvocation
      ? deps.workflowAction!({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: recordId }, context })
      : deps.workflowAction!({ actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context });
    if (readAutomatic) {
      if (custody === 'session') {
        await expect(result).resolves.toMatchObject({ state: 'succeeded', finalResult, resultId: recordId });
        run.state = 'running';
        await deps.actionAutomations!.cancel!({ run: check, context });
        expect(run.state).toBe('cancelled');
      } else {
        await expect(result).rejects.toMatchObject({ code: 'run_access_denied' });
        await expect(deps.actionAutomations!.cancel!({ run: check, context })).rejects.toMatchObject({ code: 'run_access_denied' });
      }
      expect(context.externalActionExecutionAuthorization).toBe(originalAuthorization);
      expect(originalAuthorization.binding.actionId).toBe('machines.command.run');
      return;
    }
    if (custody === 'bare') {
      await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'not_authenticated' });
      return;
    }
    await expect(result).resolves.toMatchObject(mode === 'plain' || custody === 'session'
      ? readInvocation ? { invocation: { index, progress } } : { run: { id: runId, ownerAccountId: 'requester' }, definition }
      : { ok: false, errorCode: 'content_unavailable',
          failureCause: { phase: 'workflow.run.encryption', errorCode: 'encryption_material_unavailable' } });
  });

  it.each([
    ...(['plain', 'e2ee'] as const).flatMap(mode => (['owner', 'cross_person'] as const).map(origin => ({ mode, origin }))),
    { mode: 'plain', origin: 'released_custody' } as const,
  ])(
    'reads a plugin Start origin Session through the API-token requester custody, not the installed Account ($mode, $origin)', async ({ mode, origin }) => {
    // The requester (API token) and the installed daemon Account differ. The origin Session must be read
    // with the token root's signed Home request and opened with its admitted content, never a bearer.
    const home = 'https://token-origin-home.test';
    const machineId = 'machine-1';
    const originSessionId = 'c223456789012345678901234';
    const identity = createMachineInstallationIdentityFixture();
    const target = { kind: 'machine', machineId } as const;
    const tokenId = '00000000-0000-4000-8000-000000000041';
    const serverIdentityId = 'srv_requester-home'; // Home identities match the server identity pattern the wrap producer checks.
    const machineKey = new Uint8Array(32).fill(31);
    const contentPublicKeyBytes = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const contentPublicKey = encodeBase64(contentPublicKeyBytes);
    const wrappingSecret = new Uint8Array(32).fill(37);
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'token-origin-root', binding: {
      accountId: 'requester', principalId: 'requester', credentialId: tokenId, grant: API_TOKEN_FULL_GRANT_V1,
      custodianAccountId: 'installed-owner', serverIdentityId, machineId, installationId: identity.installationId,
      actionId: 'action.invoke', requestId: 'token-origin', requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: mode, target,
    } });
    const rootVerificationUrl = `${home}${bindExternalActionExecutionAuthorizationVerifyHttpPathV1(root.binding.actionId)}`;
    http.post.mockImplementation(async (url: string, _body: unknown, options: { headers: Record<string, string> }) => {
      if (url !== rootVerificationUrl) throw new Error(`after_origin_ingress:${new URL(url).pathname}`);
      expect(options.headers).not.toHaveProperty('Authorization');
      expect(options.headers).toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, root.token);
      expect(options.headers).toHaveProperty(EXTERNAL_ACTION_EFFECT_ACTION_HEADER, root.binding.actionId);
      return { status: 200, data: { ok: true } };
    });
    const signedAuthorization = await projectExternalActionRequesterHttpAuthorization({ authorization: root,
      serverId: 'requester-profile', serverIdentityId, serverHttpBaseUrl: home, target, installationId: identity.installationId,
      privateKey: Buffer.from(identity.privateKeyBase64, 'base64url'), isCurrent: async () => true });
    if (!signedAuthorization?.requesterHttpProjection) throw new Error('signed_requester_projection_required');
    // Match daemon ingress: the HTTP projection stays frozen and custody attaches to the invocation carrier.
    const authorization = Object.defineProperties({ ...signedAuthorization }, Object.getOwnPropertyDescriptors(signedAuthorization));
    http.request.mockImplementation(async (request: { url: string }) => {
      if (!String(request.url).endsWith('/v1/auth/api-tokens/encryption-access')) throw new Error(`unexpected_request:${request.url}`);
      return { status: 200, data: { v: 1, accountId: 'requester', tokenId, encryptionAccess: wrapApiTokenEncryptionAccessV1({
        context: { serverIdentityId, accountId: 'requester', tokenId, contentPublicKey },
        wrappingSecret, contentPrivateKey: machineKey, randomBytes: length => new Uint8Array(length).fill(1) }) } };
    });
    const retire = mode === 'e2ee' ? retainApiTokenDeploymentContentAccess(authorization, { contentPublicKey,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url') }) : () => {};
    onTestFinished(retire);
    const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
    if (!custody) throw new Error(`token_content_custody_required:${JSON.stringify(http.request.mock.calls.map(([request]) => request?.url))}`);
    onTestFinished(() => custody.dispose());
    if (origin === 'released_custody') custody.dispose();
    const sessionDataKey = new Uint8Array(32).fill(41);
    const metadata = { machineId, path: tmpdir(), flavor: 'codex' };
    const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
      createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'dataKey', machineKey },
        dataKeyPublicKey: contentPublicKeyBytes }).contentPublicKeyFingerprint);
    const sessionReads: Array<Record<string, string>> = [];
    http.get.mockImplementation(async (url: string, options: { headers: Record<string, string> }) => {
      const path = new URL(url).pathname;
      expect(new URL(url).origin).toBe(home);
      // Signed by the token root's own projection for its admitted effect, never as the installed Account.
      expect(options.headers).not.toHaveProperty('Authorization');
      expect(options.headers).toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, root.token);
      expect(options.headers).toHaveProperty(EXTERNAL_ACTION_EFFECT_ACTION_HEADER, 'action.invoke');
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture(
        mode === 'plain' ? { mode } : { mode, version: 1, contentKeyFingerprint, signingKeyFingerprint: 'a'.repeat(64) }) };
      if (path === `/v2/sessions/${originSessionId}`) {
        sessionReads.push(options.headers);
        const owned = createSessionNotificationContextFixture(originSessionId);
        return { status: 200, data: { session: { ...owned, active: true, encryptionMode: mode,
          ...(mode === 'plain' ? { metadata: JSON.stringify(metadata) } : {
            dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sessionDataKey,
              recipientPublicKey: contentPublicKeyBytes, randomBytes: length => new Uint8Array(length).fill(43) })),
            metadata: encodeBase64(encrypt(sessionDataKey, 'dataKey', metadata), 'base64'),
          }),
          ...(origin === 'cross_person' ? { effectiveAccess: { v: 1, level: 'view', sources: [{ kind: 'direct', shareId: 'shared-origin' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'view', canApprovePermissions: false }] }) } } : {}),
        } } };
      }
      throw new Error(`unexpected_requester_read:${path}`);
    });
    const installedToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'installed-owner' })).toString('base64url')}.signature`;
    const deps = createCliActionDeps({ token: installedToken, credentials: { token: installedToken, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null,
      serverId: 'requester-profile', serverIdentityId, serverHttpBaseUrl: home,
      externalActionMachineRequestPrivateKey: Buffer.from(identity.privateKeyBase64, 'base64url'),
      externalActionMachineInstallationId: identity.installationId,
      resolveServerFeaturesSnapshot: () => enabledFeatures });
    const result = await deps.workflowAction!({ actionId: 'workflow.run.start', input: {
      runId: '77777777-7777-4777-8777-777777777790', source: { kind: 'inline', definition: { version: 1, blocks: [
        { kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } },
      ] } } }, context: { surface: 'plugin', authority: 'account_automation', serverId: 'requester-profile',
      actionCaller: { kind: 'plugin', pluginId: 'qa.token-origin', contributionLocalId: 'invoke' },
      defaultSessionId: originSessionId, externalActionTarget: target,
      externalActionExecutionAuthorization: authorization, actionRequestId: root.binding.requestId } })
      .catch((error: unknown) => error);
    // The installed Account's credentials never reach any request.
    expect(JSON.stringify([http.get.mock.calls, http.post.mock.calls, http.request.mock.calls])).not.toContain(installedToken);
    if (origin === 'released_custody') {
      expect(sessionReads).toHaveLength(0);
      expect(result).toMatchObject({ ok: false, errorCode: 'run_access_denied', effectAttempted: false,
        failureCause: { errorCode: 'credential_scope_denied' } });
      return;
    }
    expect(sessionReads).toHaveLength(1);
    if (origin === 'cross_person') {
      expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      expect(JSON.stringify(result)).toContain('caller_workspace_unavailable');
      return;
    }
    // Past the origin ingress, the Start continues as the requester; it is no longer refused for its workspace.
    expect(JSON.stringify(result), JSON.stringify(result)).not.toContain('caller_workspace_unavailable');
  });

  it('reads a whole Account Action contract from one runtime when a Workflow starts', async () => {
    const lease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
    });
    await lease.release();
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const homeUrl = 'https://account-contract.test';
    const home = Fastify();
    registerAccountHomeHttp(home, { accountId: 'account-1', serverId: 'srv_contract_home' });
    await registerAuthoredAccountActionRelease(home, 'account-1', { includeBundledPluginIds: ['happier.design'] });
    onTestFinished(() => home.close());
    // One Account runtime selects each plugin once; selections count composed runtimes.
    const selectionPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'];
    let designSelections = 0;
    const viaHome = async (method: 'GET' | 'POST', url: string, payload?: unknown) => {
      const path = new URL(url);
      if (path.pathname === selectionPath && JSON.stringify(payload).includes('happier.design')) designSelections += 1;
      const response = await home.inject({ method, url: path.pathname + path.search,
        ...(payload === undefined ? {} : { payload: JSON.stringify(payload), headers: { 'content-type': 'application/json' } }) });
      return { status: response.statusCode, data: response.json() };
    };
    const baseGet = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (url.endsWith('/v2/account/settings/history')) return { status: 200, data: { snapshots: [] } };
      return url.endsWith('/v1/account/encryption') ? viaHome('GET', url) : baseGet(url);
    });
    const basePost = http.post.getMockImplementation()!;
    http.post.mockImplementation(async (url: string, body: Readonly<Record<string, unknown>>) =>
      new URL(url).pathname.startsWith('/v1/plugins/') ? viaHome('POST', url, body) : basePost(url, body));
    http.request.mockResolvedValue({ status: 200, data: { v: 1, rows: [] } });
    const observeMachine = async (method: string) => {
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
        protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: {}, actionsById: {} } };
      throw new Error(`Unexpected Machine RPC ${method}`);
    };
    machineRpc.mockImplementation(async ({ method }: { method: string }) => observeMachine(method));
    const identity = createMachineInstallationIdentityFixture();
    const deps = createCliActionDeps({ token, credentials, serverId: 'profile', serverHttpBaseUrl: homeUrl,
      serverIdentityId: 'srv_contract_home', resolveServerFeaturesSnapshot: () => enabledFeatures as never,
      externalActionMachineRequestPrivateKey: Buffer.from(identity.privateKeyBase64, 'base64url'),
      externalActionMachineInstallationId: identity.installationId, sessionId: 'cli-global', mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: observeMachine },
    });
    const result = await runWithServerHttpBaseUrl(homeUrl, () => createActionExecutor(deps).execute('workflow.run.start', {
      runId: '77777777-7777-4777-8777-777777777781', source: { kind: 'inline', definition: { version: 1, defaults: {}, blocks: [
        { kind: 'action', id: 'read', actionId: 'happier.design/actions/work/read', input: {
          ref: { kind: 'literal', value: { serverId: 'srv_contract_home', artifactId: 'work' } } } },
      ] } } },
    { surface: 'cli', authority: 'account_automation', serverId: 'profile',
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory: tmpdir() } } }));
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created' } });
    // The contract has many schema pages; none of them composes the plugins again.
    expect(designSelections).toBe(1);
  }, 60_000);

  it('names an unusable E2EE currentness reading instead of an unknown Run encryption failure', async () => {
    // C114 (BL4-CONFIRM-B 11-23): the person saw content_unavailable with
    // errorClass UnknownThrownValue and no code at workflow.run.encryption.
    const runId = '55555555-5555-4555-8555-555555555555';
    const home = 'https://e2ee-currentness-invalid.test';
    const credentials = { token: workflowAccountPersonToken,
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(20) } };
    // Home reports E2EE without a content key: the Account mode owner fails closed.
    const currentness = { mode: 'e2ee', version: 1, signingKeyFingerprint: 'a'.repeat(64), contentKeyFingerprint: null, updatedAt: 1 };
    const run = WorkflowRunSummaryV1Schema.parse({ id: runId, ownerAccountId: 'account-1', sourceArtifactId: null,
      visibleTeamId: null, origin: { kind: 'direct' }, state: 'running', revision: 1, machineId: 'machine-1',
      workflowCustodyState: 'pending', originDeliveryAckRevision: null, attentionRequired: false, failureUnseen: false,
      invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false,
        inspectExecution: false, disabledReasons: [] }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z' });
    const sealedKey = Buffer.concat([Buffer.of(ENCRYPTED_DATA_KEY_LEGACY_TAG), Buffer.alloc(104, 7)]).toString('base64');
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: 'account-1',
      encryptionMode: 'e2ee', access: 'owner', dataEncryptionKey: sealedKey, callerDataEncryptionKey: sealedKey,
      recipients: [], visibleTeamId: null, ownerAccountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint: 'b'.repeat(64) } });
    http.get.mockImplementation(async (url: string) => {
      expect(url).toBe(`${home}/v1/account/encryption/currentness`);
      return { status: 200, data: currentness };
    });
    http.post.mockImplementation(async (url: string, body: Record<string, unknown>) => {
      expect(url).toBe(`${home}/v3/automations/runs/workflow-storage`);
      if (body.operation === 'get') return { data: { run, acceptedEnvelope: 'sealed', checkpointEnvelope: null, resultEnvelope: null, keyCensus } };
      throw new Error(`unexpected_workflow_read:${String(body.operation)}`);
    });
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: 'cli-global', mode: 'plain', ctx: null,
      serverId: 'e2ee-home', serverHttpBaseUrl: home, resolveServerFeaturesSnapshot: () => enabledFeatures });
    await expect(deps.workflowAction!({ actionId: 'workflow.run.get', input: { runId, includeUsage: false },
      context: { surface: 'cli' } })).resolves.toMatchObject({ ok: false, errorCode: 'content_unavailable',
      failureCause: { phase: 'workflow.run.encryption', errorCode: 'account_encryption_currentness_invalid' } });
  });

  it.each(['plain', 'unknown'] as const)('keeps an admitted approval mode %s when Home mode changes before the Artifact write', async admittedAccountEncryptionMode => {
    const credentials = { token: workflowAccountPersonToken, encryption: null, credentialProvenance: 'stored_session' as const };
    const modeReads: string[] = [];
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption')) { modeReads.push(url); return { status: 200, data: { mode: 'e2ee', updatedAt: 2 } }; }
      if (new URL(url).pathname.startsWith('/v1/artifacts/')) return { status: 404, data: { error: 'artifact_not_found' } };
      throw new Error(`Unexpected admitted approval read ${url}`);
    });
    const writes: unknown[] = [];
    http.post.mockImplementation(async (url: string, input: Record<string, unknown>) => {
      if (new URL(url).pathname !== '/v1/artifacts') throw new Error(`Unexpected admitted approval write ${url}`);
      writes.push(input);
      return { status: 400, data: { error: 'artifact_account_mode_mismatch' } };
    });
    const params = { token: credentials.token, credentials, sessionId: 'cli-global', mode: 'plain' as const, ctx: null,
      admittedAccountEncryptionMode };
    const deps = createCliActionDeps(params);
    await expect(deps.approvalsCreate!({ request: { v: 1, actionId: 'session.message.send', status: 'open',
      summary: 'Approve a message', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli', sessionId: 's1' }, actionArgs: { sessionId: 's1', message: 'hello' } }, serverId: null }))
      .rejects.toMatchObject({ code: admittedAccountEncryptionMode === 'plain'
        ? 'artifact_account_mode_mismatch' : 'account_encryption_mode_unavailable' });
    expect(modeReads).toEqual([]);
    expect(writes).toEqual(admittedAccountEncryptionMode === 'plain'
      ? [expect.objectContaining({ dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER })] : []);
  });

  it.each(['compiled_cli_missing_runtime', 'account_person', 'account_action', 'account_action_linked', 'account_action_member', 'account_action_foreign', 'compiled_cli', 'compiled_cli_no_target', 'compiled_cli_missing_machine', 'bound_cli', 'standalone_mcp', 'standalone_mcp_unbound', 'standalone_mcp_ask', 'terminal_person', 'agent_process', 'session_custody', 'inherited_custody'] as const)(
    'retains only a person CLI starter through credentialed daemon admission and stored Workflow materialization (%s)', async actor => {
    const originalExitCode = process.exitCode;
    // Private daemon control retains real loopback HTTP. Home serves the
    // authenticated Automation index consulted before the terminal effect.
    const nativeAxios = await vi.importActual<typeof import('axios')>('axios');
    http.request.mockImplementation(async request => {
      const accountResult = await accountHomeRequest(request.method ?? 'GET', new URL(request.url, request.baseURL).href, request.data, request);
      if (accountResult) return accountResult;
      if (request.url === `${serverApiUrl}${AUTOMATION_ACTION_INDEX_HTTP_PATH_V1}`) {
        expect(request.method).toBe('GET');
        return { status: 200, data: { v: 1, rows: [] } };
      }
      if (request.url === `${serverApiUrl}/v1/machines/${target.machineId}/access` && request.method === 'GET') {
        return { status: 200, data: MachineAccessGrantsListResultV1Schema.parse({
          machineId: target.machineId, custodian: machine.access.custodian, canManage: true, grants: [],
          ownDirectGrant: false, ownAccessSources: [], access: { ...machine.access, effectiveAccessClass: 'full' },
        }) };
      }
      return nativeAxios.default.request(request);
    });
    const channel = await createRequesterCurrentnessSocketHarness();
    // Run the unbound receiver first, before the real daemon registry exists.
    // Do not shut down the shared controller needed by the following cases.
    if (actor !== 'compiled_cli_missing_runtime') {
      const lease = await pluginReloadController.acquireRuntimeRegistry({
        resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
      });
      await lease.release();
    }
    const authenticationKind = actor === 'terminal_person' ? 'terminal' as const : 'account' as const;
    const authority = actor === 'terminal_person' ? 'account_automation' as const : 'present_user' as const;
    const token = actor !== 'terminal_person' ? workflowAccountPersonToken
      : `fixture.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 0,
        provenance: { v: 1, kind: authenticationKind, authority } })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    // The installed Account owns machine-1. A Team member with Use access, or a
    // person with no access, runs the same installed Action from their own CLI.
    const linkedAccountAction = actor === 'account_action_linked';
    const accountAction = actor === 'account_action' || linkedAccountAction || actor === 'account_action_member' || actor === 'account_action_foreign';
    const requesterAccountId = actor === 'account_action_member' ? 'account-2' : actor === 'account_action_foreign' ? 'account-3' : 'account-1';
    const cliCredentials = requesterAccountId === 'account-1' ? credentials : { ...credentials,
      token: `fixture.${Buffer.from(JSON.stringify({ sub: requesterAccountId, tokenEpoch: 0,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature` };
    const standaloneMcp = actor === 'standalone_mcp' || actor === 'standalone_mcp_unbound' || actor === 'standalone_mcp_ask';
    const approvalHome = actor === 'standalone_mcp_ask' ? Fastify() : null;
    const approvalArtifacts = approvalHome ? registerPlainArtifactRoutes(approvalHome, 'account-1') : null;
    if (approvalHome) onTestFinished(() => approvalHome.close());
    // An installed Account Action (Design Panel Approaches' shape) runs in this CLI's
    // Account runtime; Home serves its real authored release and Artifact storage.
    // The CLI and the Machine's daemon are separate processes: only the daemon's
    // handling of the relayed Start sees its applied plugin registry.
    if (accountAction) {
      const authoritativeLease = runtimeLease.tryAcquireAuthoritativePluginRuntimeRegistryLease;
      const cliProcess = vi.spyOn(runtimeLease, 'tryAcquireAuthoritativePluginRuntimeRegistryLease')
        .mockImplementation(leaseParams => recordingDaemonStart ? authoritativeLease(leaseParams) : null);
      onTestFinished(() => cliProcess.mockRestore());
    }
    // Home confirms the CLI's live approval endpoint before the Ask is published.
    if (accountAction) channel.server.on('connection', socket => socket.on(SOCKET_RPC_EVENTS.REGISTER,
      (packet: { method: string }) => socket.emit(SOCKET_RPC_EVENTS.REGISTERED, packet)));
    const accountHome = accountAction ? Fastify() : null;
    if (accountHome) {
      onTestFinished(() => accountHome.close());
      await registerAuthoredAccountActionRelease(accountHome, requesterAccountId, { primary: { manifest: accountWorkflowStartManifest,
        projectRoot: resolve(import.meta.dirname, '../../..'), entryPath: resolve(import.meta.dirname, 'accountWorkflowStart.testkit.ts') } });
      // Routes this release does not serve stay with the shared Home fixture.
      accountHome.setNotFoundHandler((_request, reply) => reply.code(404).send({ unrouted: true }));
      await accountHome.ready();
    }
    // Axios semantics at the HTTP boundary: a refused status is a real AxiosError
    // unless the caller's own validateStatus accepts it.
    const accountHomeRequest = async (method: string, url: string, body?: unknown,
      options?: Readonly<{ validateStatus?: ((status: number) => boolean) | null }>) => {
      if (!accountHome) return null;
      const requestUrl = new URL(url);
      const response = await accountHome.inject({ method: method.toUpperCase() as 'GET', url: requestUrl.pathname + requestUrl.search,
        ...(body === undefined ? {} : { payload: body as Record<string, unknown> }) });
      const data: unknown = response.body ? response.json() : undefined;
      if (response.statusCode === 404 && (data as { unrouted?: unknown } | undefined)?.unrouted === true) return null;
      const result = { status: response.statusCode, statusText: '', headers: response.headers, data, config: {} };
      const validateStatus = options?.validateStatus === undefined ? (status: number) => status >= 200 && status < 300 : options.validateStatus;
      if (validateStatus && !validateStatus(response.statusCode)) {
        throw new nativeAxios.AxiosError(`Request failed with status code ${response.statusCode}`,
          response.statusCode < 500 ? nativeAxios.AxiosError.ERR_BAD_REQUEST : nativeAxios.AxiosError.ERR_BAD_RESPONSE,
          undefined, undefined, result as never);
      }
      return result;
    };
    if (actor === 'standalone_mcp_ask') machineRpc.mockImplementation(async (request: { method: string }) => {
      // The Machine catalog is a transport boundary. Any command invocation
      // here is a failed Ask/no-effect assertion, not an executed fixture shell.
      expect(request.method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
      return { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: {}, actionsById: {} } };
    });
    const identity = createMachineInstallationIdentityFixture();
    const installationPrivateKey = Buffer.from(identity.privateKeyBase64, 'base64url');
    const target = { kind: 'machine' as const, machineId: 'machine-1',
      project: { machineId: 'machine-1', directory: tmpdir() } };
    const serverId = 'workflow-starter-r4';
    const originalServerId = configuration.activeServerId;
    if (actor === 'inherited_custody' || actor === 'bound_cli' || standaloneMcp) Object.assign(configuration, { activeServerId: serverId });
    const serverApiUrl = 'https://workflow-person.test';
    // Authenticated features use fetch, not the Axios Account/storage boundary.
    const featureReads: string[] = [];
    const nativeFetch = globalThis.fetch;
    let daemonHttpOrigin: string | undefined;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const featuresUrl = new URL(url instanceof Request ? url.url : url);
      if (featuresUrl.origin === daemonHttpOrigin) return nativeFetch(url, init);
      featureReads.push(featuresUrl.origin + featuresUrl.pathname);
      if (featuresUrl.origin !== serverApiUrl
        || !['/v1/features', '/v1/features/authenticated'].includes(featuresUrl.pathname)) {
        throw new Error(`Unexpected Home feature read: ${featuresUrl.origin}${featuresUrl.pathname}`);
      }
      return Response.json(FeaturesResponseSchema.parse({ ...enabledFeatures.features,
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_cli_person' } },
      }));
    }));
    const profile = await seedTestServerProfile({ id: serverId, homeId: 'srv_cli_person', serverUrl: serverApiUrl });
    if (linkedAccountAction) {
      await updateMachineRegistration(() => ({ machineId: target.machineId, accountId: requesterAccountId }), serverId);
    }
    const sessionId = 'c123456789012345678901234';
    const sessionProcess = actor === 'session_custody' || actor === 'inherited_custody';
    let custodyPath: string | undefined;
    if (sessionProcess) {
      const attribution = { serverId, accountId: 'account-1', machineId: 'machine-1', installationId: identity.installationId };
      if (actor === 'inherited_custody') {
        const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: configuration.happyHomeDir,
          sessionId, attribution, credentials });
        custodyPath = custody.path;
        vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', custody.path);
        vi.stubEnv('HAPPIER_SESSION_REQUESTER_SESSION_ID', sessionId);
      } else {
        bindRequesterSessionCredentialScope(credentials, { serverId, serverHttpBaseUrl: serverApiUrl,
          requesterSession: { sessionId, attribution } });
      }
    }
    const receiver = createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl,
      serverIdentityId: 'srv_cli_person', machineId: 'machine-1', pluginActionExecutionOwner: 'current_process',
      resolveServerFeaturesSnapshot: () => enabledFeatures });
    const app = createDaemonControlApp({ machineId: 'machine-1', controlToken: 'workflow-starter-control',
      getChildren: () => [], stopSession: async () => { throw new Error('Unexpected stop'); },
      spawnSession: async () => { throw new Error('Unexpected spawn'); },
      requestShutdown: () => { throw new Error('Unexpected shutdown'); }, onHappySessionWebhook: () => {},
      externalActionApi: { receivingCustody: testAccountActionCustody, currentServerId: serverId, currentAccountId: 'account-1', executor: receiver,
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
        verifyPat: async () => { throw new Error('Unexpected PAT'); },
        executeOriginalAccountAction: request => dispatchOriginalAccountAction({
          credentials, serverHttpBaseUrl: serverApiUrl, serverIdentityId: 'srv_cli_person',
          actionId: request.actionId, input: request.input, requestId: request.actionRequestId ?? 'mcp-workflow-start',
          target: request.target ?? { kind: 'machine', machineId: target.machineId },
          invocation: { caller: { kind: 'host' }, surface: request.surface ?? 'cli', authority: request.authority },
          authority: request.authority, signal: request.signal,
        }),
      },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('Missing daemon address');
    daemonHttpOrigin = `http://127.0.0.1:${address.port}`;
    const publicationPath = join(configuration.serversDir, serverId, 'daemon.state.json');
    await mkdir(join(configuration.serversDir, serverId), { recursive: true });
    const profileCredentialPath = join(configuration.serversDir, serverId, 'access.key');
    if (actor === 'inherited_custody') await writeFile(profileCredentialPath, JSON.stringify({ token }));
    await writeFile(publicationPath, JSON.stringify({ pid: process.pid, httpPort: address.port,
      machineId: 'machine-1', accountId: 'account-1', controlToken: 'workflow-starter-control',
      startedAt: Date.now(), startedWithCliVersion: 'test' }));
    // Real private HTTP client and daemon admission, with a fixture OS publication.
    const control = await vi.importActual<typeof import('@/daemon/externalActions/signedRootActionClient')>('@/daemon/externalActions/signedRootActionClient');
    signedRootAction.mockImplementation(control.requestDaemonSignedRootActionExecution);
    const machine = { id: 'machine-1', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
      installationId: identity.installationId, ...installationKeysAnswerFixture({ publicKey: identity.publicKeyBase64, privateKey: identity.privateKeyBase64 }, identity.installationId), installationPublicKey: Buffer.from(identity.privateKeyBase64, 'base64url').subarray(32).toString('base64'),
      access: { custodian: { accountId: 'account-1', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
    // Home answers each bearer with its own view of machine-1.
    const readsAsRequester = (options?: { headers?: Record<string, string> }) => cliCredentials !== credentials
      && options?.headers?.Authorization === `Bearer ${cliCredentials.token}`;
    const machineFor = (options?: { headers?: Record<string, string> }) => !readsAsRequester(options) ? machine
      : actor === 'account_action_member' ? { ...machine, access: { ...machine.access, role: 'use' } } : null;
    const baseGet = http.get.getMockImplementation()!;
    const daemonNetworkRequests: string[] = [];
    let recordingDaemonStart = false;
    http.get.mockImplementation(async (url: string, options?: { headers?: Record<string, string>; validateStatus?: ((status: number) => boolean) | null }) => {
      if (recordingDaemonStart) daemonNetworkRequests.push(`GET ${new URL(url).pathname}`);
      const accountRead = await accountHomeRequest('GET', url, undefined, options);
      if (accountRead) return accountRead;
      if (accountAction && url.endsWith('/v1/account/profile')) return { status: 200, data: { id: readsAsRequester(options) ? requesterAccountId : 'account-1' } };
      if (url.endsWith('/v1/features')) return { status: 200, data: FeaturesResponseSchema.parse({
        ...enabledFeatures.features, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_cli_person' } },
      }) };
      if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, share: null, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine-1',
          path: actor === 'bound_cli' ? 'relative/repo' : target.project.directory,
          ...(actor === 'bound_cli' ? { sessionWorkspaceLocationV1: { v: 1, machineId: 'machine-1',
            agentPath: 'relative/repo', machinePath: target.project.directory } } : {}),
        }), ...(linkedAccountAction ? { effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
          capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } } : {}),
      }) } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/v1/account/security')) return { status: 200, data: { v: 1, encryptionMode: 'plain',
        nativeEmail: null, password: { status: 'not_enrolled', revision: null } } };
      if (url.endsWith('/v1/machines')) return { status: 200, data: machineFor(options) ? [machineFor(options)] : [] };
      if (url.endsWith('/v1/machines/machine-1')) {
        const visible = machineFor(options);
        if (!visible) {
          // Home gives hidden and missing Machines the same exact-read 404.
          const notFound = { status: 404, statusText: 'Not Found', headers: {}, data: { error: 'machine_not_found' }, config: {} };
          if (options?.validateStatus?.(404)) return notFound;
          throw new nativeAxios.AxiosError('Request failed with status code 404', nativeAxios.AxiosError.ERR_BAD_REQUEST,
            undefined, undefined, notFound as never);
        }
        return { status: 200, data: { machine: visible } };
      }
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (url.endsWith('/v2/account/settings/history')) return { status: 200, data: { snapshots: [] } };
      if (approvalHome && new URL(url).pathname.startsWith('/v1/artifacts')) {
        const requestUrl = new URL(url);
        const response = await approvalHome.inject({ method: 'GET', url: requestUrl.pathname + requestUrl.search });
        return { status: response.statusCode, data: response.json() };
      }
      if (url.includes('/v1/artifacts?')) return readEmptyPlainArtifactListFixture(url, 'account-1');
      if (url.endsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)) return { status: 200, data: PromptLibraryRowsListResponseV1Schema.parse({
        status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
          content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })),
      }) };
      return baseGet(url);
    });
    if (accountAction) {
      const unrouted = (method: string, url: string) => { throw new Error(`Unexpected ${method} ${url}`); };
      http.put.mockImplementation(async (url: string, body: unknown, options?: Readonly<{ validateStatus?: ((status: number) => boolean) | null }>) =>
        await accountHomeRequest('PUT', url, body, options) ?? unrouted('PUT', url));
      http.delete.mockImplementation(async (url: string, options?: Readonly<{ data?: unknown; validateStatus?: ((status: number) => boolean) | null }>) =>
        await accountHomeRequest('DELETE', url, options?.data, options) ?? unrouted('DELETE', url));
    }
    const basePost = http.post.getMockImplementation()!;
    const admittedRunIds = new Set<string>();
    const runId = '77777777-7777-4777-8777-777777777779';
    const input = { runId, source: { kind: 'inline', definition: { version: 1, defaults: {},
      blocks: actor === 'standalone_mcp_ask' ? [{ kind: 'action', id: 'command', actionId: 'machines.command.run', input: {
        command: { kind: 'literal', value: 'printf MCP_COMMAND_REQUIRES_ASK' },
      } }] : [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }],
    } } };
    const command = listCompiledActionCliCommands().find(value => value.actionId === 'workflow.run.start');
    if (!command) throw new Error('workflow_run_cli_unavailable');
    const output: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((...args: unknown[]) => {
      output.push(String(args[0]));
      const callback = args.find((value): value is () => void => typeof value === 'function');
      callback?.();
      return true;
    });
    let execution: unknown;
    let admittedModeReads: number | undefined;
    const handlers = new Map<string, RpcHandler>();
    registerExternalActionRpcHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
      receivingCustody: testAccountActionCustody,
      machineId: 'machine-1', currentServerId: serverId, currentServerHttpBaseUrl: serverApiUrl,
      resolveAccountId: async () => 'account-1', resolveInstallationId: () => identity.installationId,
      externalActionMachineRequestPrivateKey: installationPrivateKey, verifyExecutionAuthorization: async () => true,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor: receiver,
      prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ authorization: request.authorization,
        purpose: { kind: 'external_action' }, machineId: 'machine-1', installationId: identity.installationId,
        installationPrivateKey, serverId, serverIdentityId: 'srv_cli_person',
        serverHttpBaseUrl: serverApiUrl, isCurrent: async () => true,
        createExecutor: admitted => {
          admittedModeReads = http.get.mock.calls.filter(([url]) => String(url).endsWith('/account/encryption/currentness')).length;
          return createCliActionExecutorFromCredentials({ credentials: admitted.credentials,
          readCredentials: async () => await admitted.isCurrent() ? admitted.credentials : null,
          serverId, serverApiUrl: admitted.serverHttpBaseUrl, serverIdentityId: 'srv_cli_person', machineId: 'machine-1',
          externalActionMachineRequestPrivateKey: installationPrivateKey, externalActionMachineInstallationId: identity.installationId,
          pluginActionExecutionOwner: 'current_process', resolveServerFeaturesSnapshot: () => enabledFeatures,
          actionsSettingsProvider: { getActionsSettings: () => admitted.accountSettingsContext!.settings.actionsSettingsV1,
            getAccountSettings: () => admitted.accountSettingsContext!.settings },
          });
        },
      }),
    });
    http.post.mockImplementation(async (url: string, body: Record<string, unknown>,
      options?: Readonly<{ validateStatus?: ((status: number) => boolean) | null }>) => {
      if (recordingDaemonStart) daemonNetworkRequests.push(`POST ${new URL(url).pathname}${body.operation ? `:${body.operation}` : ''}`);
      const accountWrite = await accountHomeRequest('POST', url, body, options);
      if (accountWrite) return accountWrite;
      if (approvalHome && new URL(url).pathname.startsWith('/v1/artifacts')) {
        const response = await approvalHome.inject({ method: 'POST', url: new URL(url).pathname, payload: body });
        return { status: response.statusCode, data: response.json() };
      }
      if (url.endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
      if (url.endsWith('/execution-authorization')) {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        // The Home issues no Start on another person's Machine without the review that person confirmed.
        if (requesterAccountId !== 'account-1') return { status: 409, data: { error: 'invalid_request',
          code: 'workflow_requester_confirmation_required' } };
        return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-cli-start',
          installationRecipient: installationRecipientAnswerFixture({ publicKey: identity.publicKeyBase64, privateKey: identity.privateKeyBase64 }, identity.installationId), binding: {
          accountId: requesterAccountId, custodianAccountId: 'account-1', authentication: { kind: authenticationKind, tokenEpoch: 0 },
          accountEncryptionMode: 'plain', serverIdentityId: 'srv_cli_person', machineId: 'machine-1', installationId: identity.installationId,
          actionId: 'workflow.run.start', requestId: request.envelope.requestId, target: request.envelope.target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        } }) };
      }
      if (url.endsWith('/v1/actions/workflow.run.start')) {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        const dispatch = handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1);
        if (!dispatch) throw new Error('Daemon Action ingress is not registered');
        recordingDaemonStart = true;
        const result = parseExternalActionDaemonDispatchResult(await dispatch({ actionId: 'workflow.run.start',
          envelope: request.envelope, executionAuthorization: request.executionAuthorization,
          principal: { accountId: requesterAccountId, authority, authentication: { kind: authenticationKind, tokenEpoch: 0 } },
          placement: { machineId: 'machine-1', target: { kind: 'machine', machineId: 'machine-1' } },
        }, { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal }));
        recordingDaemonStart = false;
        execution = result;
        if (result?.kind !== 'response') throw new Error(`daemon_start_failed:${result?.kind}`);
        return { status: 200, data: result.prepared.response };
      }
      if (accountAction && body.operation === 'admit') {
        // Workflow storage admits a runId once; the same runId again is the existing Run.
        const created = await basePost(url, body);
        if (admittedRunIds.has(String(body.runId))) return { data: { ...created.data, kind: 'existing' } };
        admittedRunIds.add(String(body.runId));
        return created;
      }
      return basePost(url, body);
    });
    let retried: unknown;
    let modeReadsAfterFirstInvoke: number | undefined;
    try {
      const deps = {
        readCredentialsFn: actor === 'inherited_custody' ? readStoredCredentials : async () => cliCredentials,
        readCredentialsForServerIdFn: actor === 'inherited_custody' ? readStoredCredentialsForServerId : async () => cliCredentials,
        getServerProfileFn: async () => profile,
        createServerFeaturesSnapshotStoreFn: () => ({ refresh: async () => enabledFeatures,
          getSnapshot: () => enabledFeatures, isRefreshTransitionActive: () => false, subscribe: () => () => undefined }),
      };
      const flags = ['--server-id', serverId, '--machine-id', target.machineId, '--project-directory', target.project.directory,
        '--request-id', 'workflow-cli-person-start', '--input-json', JSON.stringify(input), '--json'];
      if (actor.startsWith('compiled_cli')) {
        const targetFlags = actor === 'compiled_cli_no_target' ? [] : [
          ...(actor !== 'compiled_cli_missing_machine' ? ['--machine-id', target.machineId] : []),
          '--project-directory', target.project.directory,
        ];
        await runCompiledActionCliCommand({ command, argv: [...command.path, '--server-id', serverId,
          ...targetFlags, '--input-json', JSON.stringify(input), '--json'], deps });
      } else if (actor === 'bound_cli') {
        await runWithServerHttpBaseUrl(serverApiUrl, () => cmdSessionActionsExecute(['actions', 'execute', sessionId, 'workflow.run.start',
          '--action-request-id', 'workflow-cli-person-start', '--input-json', JSON.stringify(input), '--json'],
        { readCredentialsFn: async () => credentials }));
      } else if (standaloneMcp) {
        const { mcp } = runWithServerHttpBaseUrl(serverApiUrl, () => createExternalMcpServer({ credentials,
          ...(actor === 'standalone_mcp_unbound' ? {} : { defaultSessionId: sessionId }),
          machineId: target.machineId, serverFeaturesSnapshot: enabledFeatures,
          daemonControlTarget: { pid: process.pid, httpPort: address.port, controlToken: 'workflow-starter-control' },
        }));
        const client = new Client({ name: 'workflow-mcp-daemon', version: '1' });
        const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
        try {
          await mcp.connect(serverTransport); await client.connect(clientTransport);
          const result = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute',
            arguments: { actionId: 'workflow.run.start', input } }));
          const content = result.content.find(item => item.type === 'text');
          const payload: unknown = content?.type === 'text' ? JSON.parse(content.text) : null;
          expect(result.isError, JSON.stringify(result)).toBe(actor === 'standalone_mcp_unbound');
          output.push(JSON.stringify({ ok: true, data: payload }));
        } finally {
          await client.close(); await mcp.close();
        }
      } else if (accountAction) {
        // The person runs the installed Action from the CLI and approves its Ask.
        const action = linkedAccountAction ? 'start-for-session' : 'start';
        const invoke = () => handleActionsCommand(['invoke', `acme.account-workflow-start/actions/${action}`, '--server-id', serverId,
          ...(linkedAccountAction ? [] : ['--machine-id', target.machineId, '--project-directory', target.project.directory]),
          '--request-id', 'workflow-cli-person-start', '--input-json',
          JSON.stringify(linkedAccountAction ? { runId, sessionId } : { runId }), '--yes', '--json'], deps);
        await invoke();
        modeReadsAfterFirstInvoke = http.get.mock.calls.filter(([url]) => String(url).endsWith('/account/encryption/currentness')).length;
        if (actor === 'account_action' || linkedAccountAction) {
          // A retry of the same request reaches the same Run.
          const first = output.splice(0);
          await invoke();
          retried = JSON.parse(output.splice(0).join(''));
          output.push(...first);
        }
      } else if (actor === 'agent_process') {
        await runCompiledActionCliCommand({ command, argv: [...command.path, '--server-id', serverId,
          '--input-json', JSON.stringify(input), '--json'],
          agentBridgeSessionId: 'c123456789012345678901234', deps });
      } else {
        await handleActionsCommand(['invoke', 'workflow.run.start', ...flags], deps);
      }
      if (sessionProcess) {
        expect(JSON.parse(output.join('')), JSON.stringify({ output,
          posts: http.post.mock.calls.map(([url]) => url) })).toMatchObject({ ok: false, error: { code: 'approval_requester_unavailable' } });
        // A refusal cannot mint a starter: no accepted envelope or Run reaches storage.
        expect(http.post.mock.calls.filter(([, body]) => body.operation === 'admit')).toEqual([]);
        return;
      }
      if (actor === 'agent_process') {
        // Session MCP owns transport selection; an explicit Home override is invalid.
        expect(JSON.parse(output.join(''))).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(http.post.mock.calls.filter(([, body]) => body.operation === 'admit')).toEqual([]);
        return;
      }
      if (actor === 'compiled_cli_no_target' || actor === 'compiled_cli_missing_machine') {
        expect(JSON.parse(output.join(''))).toMatchObject({ ok: false, error: {
          code: actor === 'compiled_cli_missing_machine' ? 'invalid_arguments' : 'target_unavailable',
        } });
        expect(http.post.mock.calls.filter(([, body]) => body.operation === 'admit')).toEqual([]);
        return;
      }
      const commandResult = JSON.parse(output.join(''));
      const transportReads = JSON.stringify({ output, featureReads, requests: http.request.mock.calls.map(([request]) =>
        request.url), gets: http.get.mock.calls.map(([url]) => url) });
      if (actor === 'account_action_member') {
        // The requester (a Team member) crosses as themselves: the Home asks for the
        // review a person confirms, which a plugin's child doesn't carry, and its
        // typed refusal comes back unchanged.
        expect(commandResult, JSON.stringify({ output })).toMatchObject({ ok: false, error: {
          code: 'workflow_requester_confirmation_required', details: { effectAttempted: false } } });
        expect(http.post.mock.calls.filter(([, body]) => body.operation === 'admit')).toEqual([]);
        return;
      }
      if (actor === 'account_action_foreign') {
        // Another person's Machine is not this requester's to address: the
        // owner's typed refusal comes back unchanged, before any Home admission.
        expect(commandResult, JSON.stringify({ output })).toMatchObject({ ok: false, error: { code: 'access_denied',
          details: { failureCause: { phase: 'dispatch.machine_selection' }, effectAttempted: false } } });
        expect(http.post.mock.calls.filter(([url]) => String(url).includes('/v1/actions/workflow.run.start'))).toEqual([]);
        expect(http.post.mock.calls.filter(([, body]) => body.operation === 'admit')).toEqual([]);
        return;
      }
      if (accountAction) {
        // The nested Start crosses to the Machine through Home once; the CLI
        // process never runs the Machine-placed Workflow itself. Retrying the
        // same request starts no second Run.
        const posts = http.post.mock.calls.map(([url]) => new URL(String(url)).pathname);
        expect(commandResult, JSON.stringify({ execution, output, posts })).toMatchObject({ ok: true });
        expect(execution, JSON.stringify({ output, posts })).toMatchObject({ kind: 'response' });
        expect({
          relays: posts.filter(path => path === '/v1/actions/workflow.run.start').length,
          retried,
          admitted: http.post.mock.calls.filter(([, body]) => body.operation === 'admit').map(([, body]) => body.runId),
          asks: posts.filter(path => path === '/v1/artifacts').length,
        }).toMatchObject({ relays: 1, retried: { ok: true }, admitted: [runId], asks: 1 });
      }
      if (actor === 'standalone_mcp_unbound') {
        expect(commandResult, JSON.stringify({ execution, output })).toMatchObject({ ok: true,
          data: { errorCode: 'target_unavailable', details: { reason: 'workspace_unavailable' } } });
        expect(http.post.mock.calls.filter(([, body]) => body.operation === 'admit')).toEqual([]);
        return;
      }
      if (actor === 'standalone_mcp_ask') {
        expect(commandResult).toMatchObject({ ok: true, data: { kind: 'approval_request_created', actionId: 'workflow.run.start' } });
        const artifactId: unknown = commandResult.data.artifactId;
        if (typeof artifactId !== 'string') throw new Error('Missing retained Workflow approval');
        expect(approvalArtifacts?.read(artifactId)).toBeDefined();
        expect(http.post.mock.calls.filter(([, body]) => body.operation === 'admit')).toEqual([]);
        return;
      }
      if (actor === 'account_person') {
        expect(daemonNetworkRequests).toEqual([
          'GET /v1/account/profile', 'GET /v2/account/settings', 'GET /v1/account/encryption/currentness',
          'POST /v1/actions/workflow.run.start/execution-authorization/verify',
          'POST /v3/automations/runs/workflow-storage:get', 'POST /v3/automations/runs/workflow-storage:admit',
        ]);
      }
      expect(commandResult, transportReads).toMatchObject({ ok: true });
      expect(actor === 'bound_cli' ? commandResult.data.result : commandResult.data).toMatchObject({ admission: 'created' });
      const admitted = http.post.mock.calls.find(([, body]) => body.operation === 'admit')?.[1];
      expect(admitted).toBeDefined();
      if (actor === 'standalone_mcp') {
        // Private signed-root MCP resolves its Account witness through
        // workflowFamily, not the external Session RPC's requester factory.
        expect(http.get.mock.calls.some(([url]) => String(url).endsWith('/account/encryption/currentness')),
          JSON.stringify(http.get.mock.calls.map(([url]) => new URL(String(url)).pathname))).toBe(true);
      } else {
        expect(admittedModeReads).toBeDefined();
        // Finite Account materialization consumes its retained admission witness.
        // Session birth retains its separate Settings and custody bootstrap.
        if (actor !== 'bound_cli') expect(modeReadsAfterFirstInvoke
          ?? http.get.mock.calls.filter(([url]) => String(url).endsWith('/account/encryption/currentness')).length)
          .toBe(admittedModeReads!);
      }
      const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: requesterAccountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(admitted.acceptedEnvelope) });
      if (accepted.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
      expect(accepted.content.workspaceTarget.project.directory).toBe(target.project.directory);
      if (linkedAccountAction) expect(accepted.content).toMatchObject({
        origin: { originSessionId: sessionId }, workspaceTarget: { project: { machineId: target.machineId } },
      });
      // The nested Start's policy surface is its plugin caller's.
      expect(accepted.content.origin?.actionPolicy).toMatchObject({ surface: actor === 'standalone_mcp' ? 'mcp' : accountAction ? 'plugin' : 'cli' });
      if (actor === 'standalone_mcp') {
        expect(accepted.content.origin?.authenticatedStarterV1).toBeUndefined();
        expect(accepted.content.origin?.originSessionId).toBeUndefined();
        return;
      }
      expect(accepted.content.origin?.authenticatedStarterV1).toMatchObject({
        requestRef: actor.startsWith('compiled_cli') || accountAction ? expect.any(String) : 'workflow-cli-person-start',
        requester: { serverId: 'srv_cli_person', accountId: requesterAccountId },
      });
      if (actor === 'compiled_cli' || actor === 'compiled_cli_missing_runtime') {
        const request = http.post.mock.calls.map(([, body]) => ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body))
          .find(parsed => parsed.success);
        expect(request?.success).toBe(true);
        if (request?.success) {
          expect(request.data.envelope.target).toEqual(target);
          expect(accepted.content.origin?.authenticatedStarterV1?.requestRef).toBe(request.data.envelope.requestId);
        }
      }
      if (actor === 'bound_cli') expect(accepted.content.origin?.originSessionId).toBe(sessionId);
    } finally {
      process.exitCode = originalExitCode;
      Object.assign(configuration, { activeServerId: originalServerId });
      if (custodyPath) await rm(custodyPath);
      if (actor === 'inherited_custody') await rm(profileCredentialPath);
      await rm(publicationPath);
      await app.close();
      await channel.close();
    }
  // The first case loads the whole CLI.
  }, 60_000);

  it.each([401, 403, 400])('keeps permanent feature HTTP %s refusal out of storage retry', async httpStatus => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null,
      credentialProvenance: 'stored_session' }, sessionId: 'cli-global', mode: 'plain', ctx: null,
      resolveServerFeaturesSnapshot: async () => ({ status: 'error', reason: 'response_status', httpStatus }) });
    const result = await createActionExecutor(deps).execute('workflow.run.get', {
      runId: '77777777-7777-4777-8777-777777777778',
    }, { surface: 'cli' });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
  });
  it.each([
    { observation: { status: 'error', reason: 'network' }, reason: 'network', httpStatus: null },
    { observation: { status: 'error', reason: 'response_status', httpStatus: 503 }, reason: 'response_status', httpStatus: 503 },
    { observation: undefined, reason: 'missing', httpStatus: null },
  ] as const)('attributes a $reason refusal of public invocation history to Home feature observation', async ({
    observation, reason, httpStatus,
  }) => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null,
      credentialProvenance: 'stored_session' }, sessionId: 'cli-global', mode: 'plain', ctx: null,
      resolveServerFeaturesSnapshot: async () => observation });
    const result = await createActionExecutor(deps).execute('workflow.run.invocations.list', {
      runId: '77777777-7777-4777-8777-777777777778', includeContent: true,
    }, { surface: 'cli' });

    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'storage_unavailable',
      failureCause: { phase: 'workflow.feature.availability', nativeErrorReason: reason, httpStatus } });
    expect(http.post.mock.calls.some(([, body]) => body.operation === 'invocations.list')).toBe(false);
  });

  it.each(['returns', 'stays away', 'refuses the sign-in'] as const)('asks a briefly absent Home once more when it %s', async outcome => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    type Connection = ReturnType<NonNullable<Parameters<typeof createCliActionDeps>[0]['workflowHomeReadConnection']>['read']>;
    let connection: Connection = { phase: 'offline', lastConnectedAt: 1 };
    const listeners = new Set<(state: Connection) => void>();
    const observed = Promise.withResolvers<void>();
    let observations = 0;
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null,
      credentialProvenance: 'stored_session' }, sessionId: 'cli-global', mode: 'plain', ctx: null,
      workflowHomeReadConnection: { read: () => connection, subscribe: listener => {
        listeners.add(listener);
        listener(connection);
        observed.resolve();
        return () => { listeners.delete(listener); };
      } },
      resolveServerFeaturesSnapshot: async () => {
        observations++;
        if (connection.phase !== 'online') return { status: 'error', reason: 'network' };
        return { status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({
          features: { automations: { enabled: true }, workflows: { enabled: true } }, capabilities: {} }) };
      } });
    const controller = new AbortController();
    const reading = createActionExecutor(deps).execute('workflow.run.invocations.list', {
      runId: '77777777-7777-4777-8777-777777777778', includeContent: true,
    }, { surface: 'cli', signal: controller.signal });
    await observed.promise;
    expect(observations).toBe(1);
    if (outcome === 'returns') {
      connection = { phase: 'online', lastConnectedAt: 2 };
      listeners.forEach(listener => listener(connection));
      const result = await reading;
      expect(observations).toBe(2);
      expect(JSON.stringify(result)).not.toContain('workflow.feature.availability');
    } else if (outcome === 'refuses the sign-in') {
      connection = { phase: 'auth_failed', failure: { code: 'unauthorized', retryable: false }, lastConnectedAt: 1 };
      listeners.forEach(listener => listener(connection));
      const result = await reading;
      expect(observations).toBe(1);
      expect(result).toMatchObject({ ok: false });
      expect(JSON.stringify(result)).toContain('workflow.feature.availability');
    } else {
      controller.abort();
      const result = await reading.catch((error: unknown) => error);
      expect(observations).toBe(1);
      expect(result).not.toMatchObject({ ok: true });
    }
    expect(listeners.size).toBe(0);
  });

  it.each(['timeout', 'missing'] as const)('keeps a %s feature observation out of the content-unavailable arm', async reason => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null,
      credentialProvenance: 'stored_session' }, sessionId: 'cli-global', mode: 'plain', ctx: null,
      resolveServerFeaturesSnapshot: async () => reason === 'missing' ? undefined : ({ status: 'error', reason }) });
    const result = await createActionExecutor(deps).execute('workflow.run.start', {
      runId: '77777777-7777-4777-8777-777777777778',
      source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } },
      ] } },
    }, { surface: 'cli', externalActionTarget: { kind: 'machine', machineId: 'machine-1',
      project: { machineId: 'machine-1', directory: tmpdir() } } });
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'storage_unavailable' });
  });
  it.each([
    { surface: 'ui', authority: 'present_user', originless: false, teamModel: false },
    { surface: 'ui', authority: 'present_user', originless: false, teamModel: true },
    { surface: 'agent', authority: 'account_automation', originless: false, teamModel: true },
    { surface: 'cli', authority: 'account_automation', originless: false, teamModel: false },
    { surface: 'voice', authority: 'account_automation', originless: false, teamModel: false },
    { surface: 'cli', authority: 'account_automation', originless: true, teamModel: false },
  ] as const)('freezes completion and origin selection for a $surface Panel (originless: $originless, Team model: $teamModel)', async ({ surface, authority, originless, teamModel }) => {
    const lease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
    });
    await lease.release();
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const sessionId = 'c123456789012345678901234';
    const sharedSessionId = 'c123456789012345678901235';
    const identity = createMachineInstallationIdentityFixture();
    const directory = tmpdir();
    const homeUrl = 'https://panel-origin.test';
    const teamModelRef = { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'parent-model',
      teamId: 'starter-team', resourceId: 'guest-muse-share', expectedResourceRevision: 7, deliveryMode: 'brokered' } as const;
    const teamModelSelection = { v: 2, ref: { source: 'team_resource', ...teamModelRef }, updatedAt: 1 } as const;
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'origin-account' },
    } };
    const approvalHome = Fastify();
    registerAccountHomeHttp(approvalHome, { accountId: 'account-1', serverId: 'srv_panel_home' });
    const approvalArtifacts = registerPlainArtifactRoutes(approvalHome, 'account-1');
    onTestFinished(() => approvalHome.close());
    const approvalHttp = async (method: 'GET' | 'POST', url: string, payload?: unknown) => {
      const path = new URL(url);
      const response = await approvalHome.inject({ method, url: path.pathname + path.search,
        ...(payload === undefined ? {} : { payload: JSON.stringify(payload), headers: { 'content-type': 'application/json' } }) });
      return { status: response.statusCode, data: response.json() };
    };
    const baseGet = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption') || new URL(url).pathname.startsWith('/v1/artifacts')) {
        return approvalHttp('GET', url);
      }
      if (url.endsWith('/v2/account/session-follow-preferences')) return { status: 200, data: {
        ...DEFAULT_SESSION_AUTO_FOLLOW_PREFERENCES_V1, ...DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1,
        runReportPolicy: { preset: 'quiet' },
      } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (url.endsWith('/v2/account/settings/history')) return { status: 200, data: { snapshots: [] } };
      if (url.endsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)) return { status: 200, data: PromptLibraryRowsListResponseV1Schema.parse({
        status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
          content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })),
      }) };
      const requestedSessionId = [sessionId, sharedSessionId].find(id => url.endsWith(`/v2/sessions/${id}`));
      if (requestedSessionId) return { status: 200, data: { session: {
        ...createSessionNotificationContextFixture(requestedSessionId),
        active: true, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine-1', path: directory,
          flavor: 'codex', modelOverrideV1: { v: 1, modelId: 'parent-model', updatedAt: 1 }, connectedServices,
          ...(teamModel ? { modelSelectionIntentV2: surface === 'agent'
            ? { ...teamModelSelection, ref: { ...teamModelSelection.ref, resourceId: 'pending-share' } }
            : teamModelSelection } : {}) }),
        ...(requestedSessionId === sharedSessionId ? { effectiveAccess: {
          v: 1, level: 'view', sources: [{ kind: 'direct', shareId: 'shared-session' }],
          capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'view', canApprovePermissions: false }] }),
        } } : {}),
      } } };
      return baseGet(url);
    });
    const basePost = http.post.getMockImplementation()!;
    http.post.mockImplementation(async (url: string, body: Readonly<Record<string, unknown>>) => {
      if (url.endsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`)) return { status: 200, data: { status: 'listed', coverage: 'complete', rows: [] } };
      if (url.endsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`)) return { status: 200, data: { status: 'absent' } };
      return new URL(url).pathname.startsWith('/v1/artifacts') ? approvalHttp('POST', url, body) : basePost(url, body);
    });
    http.request.mockImplementation(async ({ method, url, data }) => {
      if (url === `${homeUrl}/v1/home/governance/get`) {
        expect(method?.toUpperCase()).toBe('POST');
        expect(HomeGovernanceGetInputV1Schema.parse(data)).toEqual({ projection: 'session_defaults' });
        return { status: 200, data: HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }) };
      }
      expect(method).toBe('GET');
      expect(url).toBe(`${homeUrl}${AUTOMATION_ACTION_INDEX_HTTP_PATH_V1}`);
      return { status: 200, data: { v: 1, rows: [] } };
    });
    // Roster discovery uses the direct read; credentialed capability detection
    // crosses authenticated Machine RPC. Both boundaries observe the same Machine.
    const observeMachine = async (method: string) => {
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
        protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { codex: {
          id: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny' } },
        }, opencode: {
          id: 'opencode', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true, workspaceWrites: 'deny' } },
        } } },
      };
      if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
        'cli.codex': { ok: true, data: { installed: true, version: '1', latestVersion: null,
          update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'unsupported' },
          platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } },
        'cli.opencode': { ok: true, data: { installed: true, version: '1', latestVersion: null,
          update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'unsupported' },
          platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } },
        'tool.executionRuns': { ok: true, data: { available: true, features: { detachedScope: true },
          backends: { codex: { available: true }, opencode: { available: true } } } },
      } };
      throw new Error(`Unexpected Panel Machine RPC ${method}`);
    };
    machineRpc.mockImplementation(async ({ method, machineId }: { method: string; machineId: string }) => {
      expect(machineId).toBe('machine-1');
      return observeMachine(method);
    });
    const accountSettings = AccountSettingsSchema.parse({ sessionAgentSpawnPolicyV1: { allowModelOverride: false } });
    if (surface === 'agent') setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettings,
      rawSettings: {}, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: runWithServerHttpBaseUrl(homeUrl, () => resolveAccountSettingsScopeKey({ token: token })),
      promptLibraryCatalog: { status: 'ready', rows: [{ revision: 1, record: emptyPromptLibraryRecordV1('role-overrides') }],
        tombstones: [], diagnostics: [] },
    });
    const deps = createCliActionDeps({ token, credentials, serverId: 'profile', serverHttpBaseUrl: homeUrl,
      serverIdentityId: 'srv_panel_home', resolveServerFeaturesSnapshot: () => enabledFeatures as never,
      externalActionMachineRequestPrivateKey: Buffer.from(identity.privateKeyBase64, 'base64url'),
      externalActionMachineInstallationId: identity.installationId,
      sessionId: surface === 'agent' ? sessionId : 'cli-global', mode: 'plain', ctx: null,
      ...(surface === 'agent' ? {
        rawSession: { path: directory, machineId: 'machine-1' },
        getCurrentSessionBackendTarget: () => ({ kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const }),
        getCurrentAppliedChildSelection: async () => ({ status: 'applied' as const,
          backendTarget: { kind: 'backend' as const, backendId: 'codex' }, modelId: teamModelRef.modelId,
          teamCredentialModel: { kind: 'team_credential_provider_model' as const, ...teamModelRef }, connectedServices: null }),
      } : {}),
      machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: observeMachine },
    });
    const executor = createActionExecutor(deps);
    signedRootAction.mockImplementation(async request => executor.execute(request.actionId, request.input, { surface: 'cli' }));
    const engines = ['agent:happier.agent.codex/codex', 'agent:happier.agent.opencode/opencode'];
    const plannerTargets = [
      { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
    ];
    const previousRoundContext = { document: 'Previous round evidence' };
    const input = {
      runId: '77777777-7777-4777-8777-777777777778', source: { kind: 'catalog', workflow: 'builtin:plan-with-a-panel' },
      inputs: { request: 'Plan the change', engines, previousRoundContext },
      roleOverrides: originless ? [{ roleId: 'planner', engine: { agentTargetKey: 'agent:happier.agent.opencode/opencode' } }] : [],
    } satisfies Parameters<NonNullable<typeof deps.workflowAction>>[0]['input'];
    const context: ActionExecutorContext = { surface, authority, serverId: 'profile', ...(originless ? {} : { defaultSessionId: sessionId }),
      ...(surface === 'agent' ? { actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        callerPermissionMode: 'default',
        sessionAgentSpawnPolicyV1: accountSettings.sessionAgentSpawnPolicyV1,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } } : {}),
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory } } };
    const result = await runWithServerHttpBaseUrl(homeUrl, () => executor.execute('workflow.run.start', input, context));
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created' } });
    const admission = http.post.mock.calls.find(([, body]) => body.operation === 'admit')?.[1];
    expect(admission).toBeDefined();
    const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: admission.runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(admission.acceptedEnvelope),
    });
    expect(accepted.kind).toBe('available');
    if (accepted.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    const planner = accepted.content.materializedLeaves.find(leaf => leaf.blockId === 'plan');
    expect(planner).toMatchObject({ kind: 'step', executionTarget: { kind: 'detached_run' },
      engineBindings: { reference: { kind: 'item', field: 'value' }, selections: plannerTargets.map(agentTarget => ({
        value: { agentTarget }, executionTarget: { kind: 'detached_run' }, selection: {
          agentTarget, permissionMode: 'read-only',
        },
      })) } });
    const synthesis = accepted.content.materializedLeaves.find(leaf => leaf.blockId === 'synthesis');
    expect(synthesis).toMatchObject({ kind: 'step', executionTarget: { kind: 'detached_run' } });
    if (synthesis?.kind !== 'step') throw new Error('synthesis_step_unavailable');
    // The origin has Connected authentication but no Launch Profile. Its frozen
    // selection must survive strict stored-envelope serialization with that field absent.
    if (!originless) {
      expect(planner?.selection).not.toHaveProperty('profileId');
      expect(synthesis.selection).not.toHaveProperty('profileId');
    }
    if (!originless) expect(synthesis.selection).toMatchObject({
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      modelSelection: teamModel ? { v: 2, ref: teamModelSelection.ref } : { ref: { modelId: 'parent-model' } },
      ...(teamModel ? {} : { connectedServices }),
    });
    if (!originless) return;
    const pluginWaiver = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'workflow.run.start': ['plugin'] } });
    const pluginActions = (boundSession?: string, actionsSettings = pluginWaiver,
      signal = new AbortController().signal, approvalContext = context) => createPluginInvocationActionsService({
      seed: {
        plugin: { id: 'qa.coord-live4-public', version: '0.0.1' },
        contribution: { id: 'invoke', qualifiedId: 'qa.coord-live4-public/invoke' },
        occurrenceId: 'public-driver', sourceCustody: { kind: 'development', registeredRootId: 'public-driver' },
        surface: 'ui', approvalContext,
        ...(boundSession ? { session: { id: boundSession } } : {}),
        signal, isOccurrenceCurrent: () => true,
      },
      actionExecutor: createActionExecutor({ ...deps, readActionsSettings: () => actionsSettings }),
      invokeContributedAction: async () => { throw new Error('unexpected_contributed_action'); },
    });
    const pluginRunId = '77777777-7777-4777-8777-777777777779';
    await expect(pluginActions().execute('workflow.run.start', { ...input, runId: pluginRunId }))
      .resolves.toMatchObject({ admission: 'created' });
    const pluginAdmission = http.post.mock.calls.find(([, body]) => body.operation === 'admit' && body.runId === pluginRunId)?.[1];
    const pluginAccepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: pluginRunId },
      envelope: parseWorkflowStoredContentEnvelopeV1(pluginAdmission.acceptedEnvelope),
    });
    expect(pluginAccepted).toMatchObject({ kind: 'available', content: {
      authorization: { principal: { kind: 'plugin', pluginId: 'qa.coord-live4-public', contributionLocalId: 'invoke' } },
      workspaceTarget: accepted.content.workspaceTarget,
      materializedLeaves: accepted.content.materializedLeaves,
    } });
    const sessionAddress = { serverId: 'profile', sessionId };
    const hostedContext = (admittedSession = sessionAddress): ActionExecutorContext => ({
      ...context, externalActionTarget: undefined,
      sessionTargetsV1: { actionId: 'action.invoke', field: 'sessionId', selector: false, targets: [admittedSession] },
    });
    const addressRunId = '77777777-7777-4777-8777-777777777782';
    const explicitRunId = '77777777-7777-4777-8777-777777777780';
    const target = { kind: 'machine', machineId: 'machine-1' } as const;
    const signedRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'hosted-panel-root', binding: {
      accountId: 'account-1', custodianAccountId: 'account-1', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'srv_panel_home', machineId: 'machine-1', installationId: identity.installationId,
      actionId: 'action.invoke', requestId: 'hosted-panel', requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain', target,
    } });
    const authorization = await projectRequesterAccountActionAuthorization({
      authorization: signedRoot, serverIdentityId: 'srv_panel_home',
      bootstrap: { credentials, serverHttpBaseUrl: homeUrl, isCurrent: async () => true,
        attribution: { serverId: 'profile', accountId: 'account-1', machineId: 'machine-1', installationId: identity.installationId } },
    });
    if (!authorization) throw new Error('hosted_panel_requester_custody_required');
    const startHosted = (runId: string, host: ActionExecutorContext, address = sessionAddress) => {
      const actions = pluginActions(undefined, pluginWaiver, undefined, host);
      return actions.execute('workflow.run.start', { ...input, runId }, { sessionAddress: address });
    };
    const explicit = pluginActions(sessionId, pluginWaiver, undefined, context);
    await expect.soft(startHosted(addressRunId, { ...hostedContext(), externalActionTarget: target,
      externalActionExecutionAuthorization: authorization, actionRequestId: signedRoot.binding.requestId,
      mountedHostedUiEffect: true })).resolves.toMatchObject({ admission: 'created' });
    await expect.soft(explicit.execute('workflow.run.start', { ...input, runId: explicitRunId }))
      .resolves.toMatchObject({ admission: 'created' });
    for (const runId of [addressRunId, explicitRunId]) {
      const admitted = http.post.mock.calls.find(([, body]) => body.operation === 'admit' && body.runId === runId)?.[1];
      expect.soft(admitted).toBeDefined();
      if (!admitted) continue;
      const persisted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(admitted.acceptedEnvelope),
      });
      expect(persisted).toMatchObject({ kind: 'available', content: {
        origin: { originSessionId: sessionId },
        workspaceTarget: { project: { machineId: 'machine-1', directory } },
        authorization: { principal: { kind: 'plugin', pluginId: 'qa.coord-live4-public', contributionLocalId: 'invoke' } },
      } });
      if (persisted.kind !== 'available') throw new Error('plugin_accepted_snapshot_unavailable');
      const accepted = persisted.content;
      const step = buildWorkflowActionContext({ runId, authorization: accepted.authorization, origin: accepted.origin });
      const outcome = resolveApprovalRequesterConfirmationV1({
        context: { ...step, runtimeAccountId: 'account-1', defaultSessionId: sessionId,
          serverId: 'profile', serverIdentityId: 'srv_panel_home' },
        actionId: ACTION_INVOKE_ACTION_ID_V1,
        input: { action: { pluginId: 'qa.coord-live4-public', localId: 'save' }, input: { result: 'generated-variant' } },
        required: false,
      });
      // Direct child tests do not acquire a requester from hosted effect consent.
      // Parent Action admission owns that cause and is exercised in Protocol.
      expect.soft(outcome).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
      expect.soft(step.actionRequestAttributionV1).toBeUndefined();
    }
    const deniedRunId = '77777777-7777-4777-8777-777777777783';
    const sharedAddress = { ...sessionAddress, sessionId: sharedSessionId };
    await expect(startHosted(deniedRunId, hostedContext(), sharedAddress))
      .rejects.toMatchObject({ code: 'session_address_unsupported' });
    expect.soft(await startHosted(deniedRunId, hostedContext(sharedAddress), sharedAddress).catch((error: unknown) => error))
      .toMatchObject({ code: 'target_unavailable', data: { details: { reason: 'caller_workspace_unavailable' } } });
    const unverifiedPlacement: ActionExecutorContext = { ...hostedContext(), externalActionTarget: {
      kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory, workspaceRefId: 'unverified-checkout' },
    } };
    await expect.soft(startHosted(deniedRunId, unverifiedPlacement))
      .rejects.toMatchObject({ code: 'target_unavailable', data: { details: { reason: 'workspace_unavailable' } } });
    // An approved API-token root on an encrypted Account admitted metadata only: its nested
    // Start says the token needs encryption access instead of an unavailable workspace.
    const tokenRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'hosted-panel-token-root', binding: {
      accountId: 'account-1', custodianAccountId: 'account-1', principalId: 'account-1',
      credentialId: '00000000-0000-4000-8000-000000000034', grant: API_TOKEN_FULL_GRANT_V1,
      serverIdentityId: 'srv_panel_home', machineId: 'machine-1', installationId: identity.installationId,
      actionId: 'action.invoke', requestId: 'hosted-panel-token', requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'e2ee', target,
    } });
    expect.soft(await startHosted(deniedRunId, { ...hostedContext(), externalActionTarget: target,
      externalActionExecutionAuthorization: tokenRoot, actionRequestId: tokenRoot.binding.requestId,
      mountedHostedUiEffect: true }).catch((error: unknown) => error))
      .toMatchObject({ code: 'client_required', data: { details: { requiredFact: 'api_token_encryption_access' } } });
    expect(http.post.mock.calls.some(([, body]) => body.operation === 'admit' && body.runId === deniedRunId)).toBe(false);
    // The person's Require for plugin Starts still applies to an originless plugin Start before admission.
    const unwaivedRunId = '77777777-7777-4777-8777-777777777781';
    // A Session-less plugin still has its Home route and Machine origin for the person's required Ask.
    const requiredSignal = new AbortController();
    const unwaived = pluginActions(undefined, ActionsSettingsV1Schema.parse({ v: 1,
      actions: { 'workflow.run.start': { approvalRequiredSurfaces: ['plugin'] } } }), requiredSignal.signal)
      .execute('workflow.run.start', { ...input, runId: unwaivedRunId }).then(result => result, error => error);
    try {
      const approvalId = await vi.waitFor(() => {
        const creation = http.post.mock.calls.find(([url]) => new URL(url).pathname === '/v1/artifacts')?.[1];
        const artifactId = creation?.id;
        if (typeof artifactId !== 'string') throw new Error('approval_artifact_id_required');
        expect(approvalArtifacts.read(artifactId)).toMatchObject({ ownerAccountId: 'account-1', encryptionMode: 'plain', access: 'owner' });
        return artifactId;
      });
      const request = ApprovalRequestV2Schema.parse(await deps.approvalsGet!({ artifactId: approvalId }));
      expect(request).toMatchObject({ status: 'open', actionId: 'workflow.run.start', requestedSurface: 'plugin',
        actionArgs: { runId: unwaivedRunId }, executionOriginV1: {
          serverId: 'profile', machineId: 'machine-1', surface: 'plugin', authority: 'account_automation',
          caller: { kind: 'plugin', pluginId: 'qa.coord-live4-public', contributionLocalId: 'invoke' },
        } });
      expect(http.post.mock.calls.some(([, body]) => body.operation === 'admit' && body.runId === unwaivedRunId)).toBe(false);
    } finally {
      requiredSignal.abort();
      await unwaived;
    }
    // The device reviews the same Action it reissues after Save. This receipt is
    // owned by the requesting Account, independently of the installed custodian.
    const reviewedPluginId = 'qa.panel-native';
    const reviewedRunId = '77777777-7777-4777-8777-777777777784';
    const nativeSettings = ActionsSettingsV1Schema.parse({ v: 1,
      actions: { 'artifact.create': { approvalRequiredSurfaces: ['agent'] } },
      approvalWaivedSurfaces: { 'workflow.run.start': ['plugin'] },
    });
    const nativeOwners = createProductionPluginInvocationServiceOwners({
      actionExecutor: createActionExecutor({ ...deps, readActionsSettings: () => nativeSettings }),
      invokeContributedAction: async () => { throw new Error('unexpected_nested_contributed_action'); },
    });
    const nativeRuntime = createExternalActionRuntime('global', reviewedPluginId, async ({ services, sessionTargetsV1, signal }) => {
      const admittedAddress = sessionTargetsV1?.targets[0];
      if (!admittedAddress) throw new Error('native_panel_session_not_admitted');
      await services.actions.execute('workflow.run.start', { ...input, runId: reviewedRunId }, { sessionAddress: admittedAddress, signal });
    }, undefined, undefined, undefined, nativeOwners, 'writesRemote', undefined, {
      localId: 'start', surfaces: ['ui', 'plugin'], placementBindings: [],
      sessionTarget: { field: 'sessionId', cardinality: 'one' },
      inputSchema: { type: 'object', properties: { sessionId: { type: 'string' } }, required: ['sessionId'], additionalProperties: false },
      confirmationWhen: { presentUserUi: true },
    });
    const nativeDir = await mkdtemp(join(tmpdir(), 'panel-native-review-'));
    const nativeController = createPluginReloadController({ happyHomeDir: nativeDir });
    onTestFinished(async () => { await nativeController.shutdown(); await rm(nativeDir, { recursive: true, force: true }); });
    const nativeLease = await nativeController.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => nativeRuntime });
    await nativeLease.release();
    const listNative = createCommittedContributedActionDefinitionLister({
      tryAcquireRuntimeRegistryLease: () => nativeController.tryAcquireRuntimeRegistry(),
    });
    const nativeExecutor = createActionExecutor({ ...deps, readActionsSettings: () => nativeSettings,
      listContributedActionDefinitions: listNative,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listNative),
      invokeContributedAction: createCommittedContributedActionInvoker({
        daemonHoldsApprovalWaiter: true,
        requestCurrentIntent: async () => { throw new Error('native_start_must_review_in_flow'); },
        acquireRuntimeRegistryLease: async () => {
          const acquired = nativeController.tryAcquireRuntimeRegistry();
          if (!acquired) throw new Error('native_panel_registry_unavailable');
          return acquired;
        },
      }),
    });
    const nativeInput = { action: { pluginId: reviewedPluginId, localId: 'start' }, input: { sessionId } };
    const nativeStart = async (requestId: string, reviewDigest?: string) => {
      const host: ActionExecutorContext = {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        interactivePresentation: 'unavailable', callerPermissionMode: 'default',
        serverId: 'profile', serverIdentityId: 'srv_panel_home', runtimeAccountId: 'account-1',
        actionRequestId: requestId, externalActionTarget: target,
      };
      const reviewed = reviewDigest
        ? bindPresentUserActionConfirmationV1(ACTION_INVOKE_ACTION_ID_V1, nativeInput, host, reviewDigest) : host;
      const receiver: ActionExecutorContext = reviewDigest ? {
        ...reviewed, surface: 'plugin', authority: 'account_automation', mountedHostedUiAction: true,
        actionCaller: { kind: 'plugin', pluginId: reviewedPluginId, contributionLocalId: 'surface',
          sourceCustody: { kind: 'development', registeredRootId: `fixture-root:${reviewedPluginId}` },
          initiatingCaller: { kind: 'host' } },
      } : host;
      // This fixture supplies the Home-verified authorization at the transport boundary.
      const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ ...signedRoot,
        binding: { ...signedRoot.binding, requestId, custodianAccountId: 'account-machine-custodian' },
      });
      const requester = await projectRequesterAccountActionAuthorization({ authorization: signed,
        serverIdentityId: 'srv_panel_home', bootstrap: { credentials, serverHttpBaseUrl: homeUrl, isCurrent: async () => true,
          attribution: { serverId: 'profile', accountId: 'account-1', machineId: 'machine-1', installationId: identity.installationId } },
      });
      if (!requester) throw new Error('native_panel_requester_custody_required');
      return runWithServerHttpBaseUrl(homeUrl, () => nativeExecutor.execute(ACTION_INVOKE_ACTION_ID_V1, nativeInput, {
        ...receiver, externalActionExecutionAuthorization: requester,
        signExternalActionApprovalInput: ({ actionId, input, target, requesterConfirmation, sessionTargetsV1 }) =>
          signExternalActionApprovalInputV1({ authorizationToken: signed.token, actionId, input, target,
            ...(requesterConfirmation ? { requesterConfirmation } : {}), ...(sessionTargetsV1 ? { sessionTargetsV1 } : {}),
            privateKey: Buffer.from(identity.privateKeyBase64, 'base64url') }),
      }));
    };
    const review = await nativeStart('panel-review');
    expect(review, JSON.stringify(review)).toMatchObject({
      ok: false, errorCode: 'action_interactive_review_required', details: { reviewDigest: expect.any(String) },
    });
    if (review.ok || !review.details || typeof review.details !== 'object'
      || !('reviewDigest' in review.details) || typeof review.details.reviewDigest !== 'string') {
      throw new Error('panel_native_review_digest_unavailable');
    }
    const admittedRun = () => http.post.mock.calls.find(([, body]) => body.operation === 'admit' && body.runId === reviewedRunId)?.[1];
    expect(admittedRun()).toBeUndefined();
    const confirmed = await nativeStart('panel-confirmed', review.details.reviewDigest);
    expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ ok: true });
    const persistedNative = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: reviewedRunId },
      envelope: parseWorkflowStoredContentEnvelopeV1(admittedRun()?.acceptedEnvelope),
    });
    if (persistedNative.kind !== 'available') throw new Error('native_panel_workflow_not_admitted');
    const nativeStep = buildWorkflowActionContext({
      runId: reviewedRunId, authorization: persistedNative.content.authorization, origin: persistedNative.content.origin,
    });
    const saveArtifactId = '77777777-7777-4777-8777-777777777785';
    const save = await runWithServerHttpBaseUrl(homeUrl, () => nativeExecutor.execute('artifact.create', {
      artifactId: saveArtifactId, header: { title: 'Save variant' }, body: '{}',
    }, { ...nativeStep, surface: 'agent', serverId: 'profile', serverIdentityId: 'srv_panel_home',
      runtimeAccountId: 'account-1', defaultSessionId: persistedNative.content.origin?.originSessionId }));
    expect(save, JSON.stringify(save)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    if (!save.ok || !isPluginActionApprovalRequestCreated(save.result)) throw new Error('panel_save_ask_not_created');
    expect(approvalArtifacts.read(save.result.artifactId)).toMatchObject({ ownerAccountId: 'account-1',
      encryptionMode: 'plain', access: 'owner' });
    expect(await deps.approvalsGet!({ artifactId: save.result.artifactId })).toMatchObject({
      status: 'open', actionId: 'artifact.create', actionArgs: { artifactId: saveArtifactId },
    });
    expect(approvalArtifacts.read(saveArtifactId)).toBeUndefined();
    expect(persistedNative.content.origin?.actionRequestAttributionV1?.requester).toEqual({
      serverId: 'srv_panel_home', accountId: 'account-1',
    });
    expect(accepted.content.origin).toEqual({ kind: 'direct', actionPolicy: { surface, authority } });
    expect(synthesis.selection).toMatchObject({
      agentTarget: plannerTargets[1],
      permissionMode: 'read-only',
    });
    // Native start/terminal observation and Agent execution are process boundaries.
    // CLI admission, discovery, materialization, completion and input binding stay real.
    const store = createInMemoryWorkflowCoordinatorStore();
    const terminals = engines.map(() => createDeferred<void>());
    const plannerSteps: Parameters<WorkflowStepExecutor>[0][] = [];
    const synthesisSteps: Parameters<WorkflowStepExecutor>[0][] = [];
    const coordinator = createWorkflowCoordinator({ store,
      resolveWorkspace: async () => ({ ok: true, workspace: accepted.content.workspaceTarget.project }),
      executeStep: async step => {
        if (step.step.id === 'synthesis') {
          synthesisSteps.push(step);
          return { kind: 'completed', result: { document: 'Synthesized terminal evidence' }, resultEncoding: 'typed' };
        }
        if (step.step.id !== 'plan') throw new Error(`Unexpected Panel step ${step.step.id}`);
        plannerSteps.push(step);
        const index = step.item!.index;
        await terminals[index]!.promise;
        return index === 0 ? { kind: 'failed', code: 'native_plan_failed' }
          : { kind: 'completed', result: 'terminal plan' };
      },
    });
    const running = coordinator.run({ ...accepted.content, runId: admission.runId });
    try {
      await vi.waitFor(() => expect(plannerSteps).toHaveLength(2));
      expect(plannerSteps.map(step => ({ engine: step.item?.value, target: step.execution.agentTarget,
        executionTarget: step.executionTarget, permissionMode: step.execution.permissionMode, values: step.input.values })))
        .toEqual(expect.arrayContaining(engines.map((engine, index) => ({ engine, target: plannerTargets[index],
          executionTarget: { kind: 'detached_run' }, permissionMode: 'read-only', values: ['Plan the change', previousRoundContext] }))));
      expect(synthesisSteps).toEqual([]);
      terminals[0]!.resolve();
      await vi.waitFor(() => expect(store.list().find(row => row.blockId === 'plan' && row.lifecycle === 'failed'))
        .toMatchObject({ reason: 'native_plan_failed' }));
      // One terminal failure cannot release synthesis while its peer is still observing.
      expect(synthesisSteps).toEqual([]);
    } finally { terminals.forEach(terminal => terminal.resolve()); await running; }
    expect(await running).toMatchObject({ state: 'waiting_for_review' });
    expect(synthesisSteps).toHaveLength(1);
    expect(synthesisSteps[0]!.execution).toMatchObject(synthesis.selection);
    expect(synthesisSteps[0]!.input.values).toEqual(['Plan the change', previousRoundContext, [
      { index: 0, status: 'failed', reason: 'native_plan_failed' },
      { index: 1, status: 'completed', results: { plan: 'terminal plan' } },
    ]]);
    expect(store.list().filter(row => row.blockId === 'plan')).toEqual(expect.arrayContaining([
      expect.objectContaining({ lifecycle: 'failed', reason: 'native_plan_failed' }),
      expect.objectContaining({ lifecycle: 'completed', result: 'terminal plan' }),
    ]));
    expect(store.list().find(row => row.blockId === 'synthesis')).toMatchObject({ lifecycle: 'waiting_for_review',
      result: { document: 'Synthesized terminal evidence' }, resultContract: { kind: 'json' } });
  });
  it.each([
    { discussionOrigin: false, caller: 'host' },
    { discussionOrigin: false, caller: 'host_explicit_participant' },
    { discussionOrigin: true, caller: 'host' },
    { discussionOrigin: false, caller: 'host_without_mode' },
    { discussionOrigin: false, caller: 'host_command' },
    { discussionOrigin: false, caller: 'invalid_agent_causal' },
    { discussionOrigin: false, caller: 'managed_project' },
  ])('keeps fresh Workflow materialization in the admitted Account holder (caller: $caller, Discussion: $discussionOrigin)', async ({ discussionOrigin, caller }) => {
    // Real daemon publication with no SCM plugin: a plain directory is valid.
    const lease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
    });
    await lease.release();
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const requesterFolder = await mkdtemp(join(tmpdir(), 'requester-folder-'));
    onTestFinished(() => rm(requesterFolder, { recursive: true, force: true }));
    const managedRef = caller === 'managed_project' ? {
      v: 2 as const, kind: 'managed' as const, id: 'coder-checkout', serverId: 'srv_fresh_home', managedId: 'coder-guest',
      controller: { machineId: 'machine-1', installationId: 'installation' }, rootPath: '/home/coder/qa-rws-repo', createdAtMs: 1,
    } : undefined;
    const guestStat = vi.fn(async () => localWorkspaceSource.stat(tmpdir()));
    const rawSettings = { workDepthLimit: 2 };
    const source = { source: 'network' as const, scopeKey: resolveAccountSettingsScopeKey({ token: token }),
      settings: AccountSettingsSchema.parse(rawSettings), rawSettings, settingsVersion: 1, settingsSecretsReadKeys: [], loadedAtMs: 1 };
    // Account currentness and HTTP are external boundaries. The captured holder,
    // factory, catalog hydration and fresh materializer remain real.
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot: source,
      serverHttpBaseUrl: 'https://workflow-custody.example.invalid', isCurrent: async () => true });
    setActiveAccountSettingsSnapshot({ ...source, scopeKey: 'other-account' });
    const ambient = getActiveAccountSettingsSnapshot();
    const post = http.post.getMockImplementation()!;
    http.post.mockImplementation(async (url: string, body: Readonly<Record<string, unknown>>) => {
      if (url.endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
      if (managedRef) {
        const key = { kind: 'workspace-ref', serverId: managedRef.serverId, id: managedRef.id };
        const row = ProjectAccountRowV1Schema.parse({ key, revision: 0, content: { t: 'plain', v: { key, value: managedRef } } });
        if (url.endsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`)) {
          return { status: 200, data: { status: 'listed', rows: [row], coverage: 'complete' } };
        }
        if (url.endsWith(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`)) {
          expect(body).toEqual({ key });
          return { status: 200, data: { status: 'present', row } };
        }
      }
      return post(url, body);
    });
    const get = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (caller === 'invalid_agent_causal' && path === '/v2/sessions/c123456789012345678901234'
        || caller === 'host_explicit_participant' && (path === '/v2/sessions/c123456789012345678901234'
          || path === '/v2/sessions/c123456789012345678901235')) {
        return { status: 200, data: { session: createSessionRecordFixture({ id: path.split('/').at(-1)!,
          encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine-1', path: tmpdir(), permissionMode: 'default' }) }) } };
      }
      if (managedRef && path === '/v1/account/encryption') {
        return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      }
      if (path === '/v2/sessions' || path === '/v2/sessions/archived') {
        return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
      }
      if (url.endsWith('/v2/account/settings')) {
        return { status: 200, data: { version: 1, content: { t: 'plain', v: rawSettings } } };
      }
      if (url.includes('/v1/artifacts?')) return readEmptyPlainArtifactListFixture(url, 'account-1');
      if (url.endsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)) {
        return { status: 200, data: PromptLibraryRowsListResponseV1Schema.parse({
          status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1, content: { t: 'plain', v:
            key === 'role-overrides' ? { key, value: { v: 1, overrides: { scout: { roleId: 'scout',
              instructionsOverride: roleInstructionsFromTextV1('Use the admitted Workflow Account.') } } } } : emptyPromptLibraryRecordV1(key) } })),
        }) };
      }
      return get(url);
    });
    if (discussionOrigin) {
      // Real Discussion metadata/key/message codecs; only Home HTTP is supplied.
      http.request.mockImplementation(async (request: { url: string }) => {
        const content = { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Review this answer' }] } };
        const message = { id: 'question-1', discussionId: 'discussion-1', localId: 'question-local', seq: 2,
          authorAccountId: 'account-1', accountActor: { v: 1, accountId: 'account-1', profile: null },
          producerV1: null, content, mentionedAccountIds: [], createdAt: 1 };
        if (new URL(request.url).pathname === '/v1/discussions/discussion-1') return { status: 200, data: { discussion: {
          id: 'discussion-1', ownerAccountId: 'account-1', encryptionMode: 'plain', anchor: null,
          access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: 'create-local',
          titleContent: { t: 'plain', v: { v: 1, title: 'Review' } }, latestMessage: {
            id: message.id, localId: message.localId, seq: message.seq, authorAccountId: message.authorAccountId,
            accountActor: message.accountActor, producerV1: message.producerV1, createdAt: message.createdAt,
          },
          messageSeq: 2, lastReadSeq: 0, unreadCount: 1, unreadMentionCount: 0, recentAuthorAccountIds: ['account-1'],
          archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true, restore: false,
            askAgent: true, sendToSession: true, manageAccess: true, leave: false },
        } } };
        if (new URL(request.url).pathname === '/v1/discussions/discussion-1/messages') return { status: 200,
          data: { messages: [message], hasMoreOlder: false, messageSeq: 2 } };
        throw new Error('unexpected_discussion_http');
      });
    }
    const features = discussionOrigin ? { ...enabledFeatures, features: FeaturesResponseSchema.parse({
      ...enabledFeatures.features, features: { ...enabledFeatures.features.features,
        sessions: { enabled: true, conversations: { enabled: true } }, sharing: { enabled: true, session: { enabled: true } } },
    }) } : enabledFeatures;
    const deps = createCliActionDeps({ token, credentials, savedSecretOperationContext: operationContext,
      serverId: 'profile', serverHttpBaseUrl: operationContext.serverHttpBaseUrl, resolveServerFeaturesSnapshot: () => features as never,
      ...(discussionOrigin || managedRef ? { serverIdentityId: 'srv_fresh_home' } : {}),
      ...(managedRef ? { restoreManagedWorkflowWorkspaceSource: async () => ({
        ...localWorkspaceSource, id: 'managed-workflow-guest', kind: 'target' as const, stat: guestStat,
      }) } : {}),
      // On a computer with separate users, the installed daemon knows the requester's own folder.
      ...(caller === 'host_command' ? { resolveWorkflowRequesterFolder: async (asker: ActionExecutorContext, work: string) => {
        expect(asker).toMatchObject({ authority: 'present_user' });
        return work === 'command' ? requesterFolder : undefined;
      } } : {}),
      ...(caller === 'host_command' || caller === 'host_explicit_participant' ? { machineActionDirectTargetTransport: {
        machineId: 'machine-1', invoke: async (method: string) => {
          if (method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            throw new Error(`Unexpected command admission Machine RPC ${method}`);
          }
          return { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: {}, actionsById: {} } };
        },
      } } : {}),
      sessionId: 'cli-global', mode: 'plain', ctx: null });
    const context: ActionExecutorContext = { serverId: 'profile', surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, ...(caller === 'host_without_mode' || caller === 'host_command' ? {} : { callerPermissionMode: 'default' }),
      ...(caller === 'host_explicit_participant' ? { defaultSessionId: 'c123456789012345678901234' } : {}),
      externalActionTarget: { kind: 'machine', machineId: 'machine-1', project: {
        machineId: 'machine-1', directory: managedRef?.rootPath ?? (caller === 'host_command' ? '~' : tmpdir()), ...(managedRef ? { workspaceRefId: managedRef.id } : {}),
      } },
      ...(caller === 'invalid_agent_causal' ? { surface: 'agent', authority: 'account_automation',
        actionCaller: { kind: 'session', sessionId: 'c123456789012345678901234', starterDepth: 0, turnDepth: 0 },
        // Null denotes an absent ceiling; malformed present authority must refuse before reads.
        defaultSessionId: 'c123456789012345678901234', causalPermissionAuthority: {
          kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'not-a-permission-mode' } } : {}),
    };
    const request = { actionId: 'workflow.run.start', input: {
      runId: '77777777-7777-4777-8777-777777777777', source: { kind: 'inline', definition: { version: 1,
        defaults: caller === 'host_explicit_participant' ? {} : { roleId: 'scout' },
        ...(caller === 'host_explicit_participant' ? { inputs: [{ name: 'chosen', valueType: 'json' as const,
          required: true, inputType: { hostType: 'agentParticipant' as const } }] } : {}),
        roles: [{ roleId: 'scout', runsAs: { kind: 'session' },
          engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } }],
        blocks: caller === 'host_command'
          ? [{ kind: 'action', id: 'command', actionId: 'machines.command.run', input: {
            command: { kind: 'literal', value: 'printf QA_RUNS_A_COMMAND_ADMISSION' },
          } }]
          : caller === 'host_explicit_participant'
            ? [{ kind: 'step', id: 'review', execution: { participant: { kind: 'input', name: 'chosen' } },
              document: { text: 'Review', references: [], attachments: [] } }]
            : [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }] } },
      ...(caller === 'host_explicit_participant' ? { inputs: { chosen: { kind: 'session' as const,
        session: { serverId: 'profile', sessionId: 'c123456789012345678901235' } } } } : {}),
      ...(discussionOrigin ? { origin: { kind: 'discussion' as const,
        discussion: { serverId: 'srv_fresh_home', discussionId: 'discussion-1' }, addressingMessageId: 'question-1' },
        onComplete: { kind: 'originating_discussion' as const } } : {}),
    }, context } satisfies Parameters<NonNullable<typeof deps.workflowAction>>[0];
    const admission = (caller === 'host_command' ? (async () => {
      const prepared = await deps.prepareHostReviewedChildren!(request);
      expect(prepared).toMatchObject({ children: [{ action: 'machines.command.run' }] });
      if (!prepared || !('children' in prepared) || !prepared.executeAdmittedAction) {
        throw new Error('Workflow command preparation unavailable');
      }
      const result = await prepared.executeAdmittedAction({ ...request,
        execute: context => createActionExecutor(deps).execute(request.actionId, request.input, context),
      });
      return result.ok ? result.result : result;
    })() : deps.workflowAction!(request));
    if (caller === 'invalid_agent_causal') {
      expect(await admission, JSON.stringify(await admission)).toMatchObject({ ok: false,
        errorCode: 'run_access_denied' });
      expect(http.get.mock.calls.filter(([url]) => String(url).includes('/sessions'))).toEqual([]);
      expect(http.post.mock.calls.filter(([url, body]) => String(url).includes('/sessions')
        || typeof body.operation === 'string')).toEqual([]);
      return;
    }
    const result = await admission;
    // A complete participant consumes only the origin availability observation.
    if (caller === 'host_explicit_participant') expect(http.get.mock.calls.filter(([url]) =>
      new URL(String(url)).pathname === '/v2/sessions/c123456789012345678901234')).toHaveLength(1);
    expect(result, JSON.stringify({ result, requests: http.request.mock.calls.map(([request]) =>
      ({ method: request.method, path: new URL(request.url).pathname })),
      gets: http.get.mock.calls.map(([url]) => url) })).toMatchObject({ admission: 'created' });
    expect(getActiveAccountSettingsSnapshot()).toBe(ambient);
    const captured = operationContext.readSnapshot();
    expect(captured).not.toBeNull();
    if (!captured) throw new Error('Workflow holder retired');
    if (caller !== 'host_explicit_participant') expect(readAccountRoleOverridesFromSnapshot(captured)).toMatchObject({ status: 'ready', overrides: {
      scout: { roleId: 'scout', instructionsOverride: roleInstructionsFromTextV1('Use the admitted Workflow Account.') },
    } });
    const admitted = http.post.mock.calls.find(([, body]) => body.operation === 'admit')?.[1];
    expect(admitted).toBeDefined();
    const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: admitted.runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(admitted.acceptedEnvelope),
    });
    expect(accepted.kind).toBe('available');
    if (accepted.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    if (managedRef) {
      const { id: workspaceId, serverId, controller, managedId, rootPath } = managedRef;
      expect(guestStat).toHaveBeenCalledWith(rootPath);
      expect(http.post.mock.calls.filter(([url]) => String(url).includes(PROJECT_ACCOUNT_ROWS_ROUTE_V1))
        .map(([url]) => new URL(String(url)).pathname)).toEqual([`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`]);
      expect(accepted.content.workspaceTarget).toMatchObject({
        project: { machineId: controller.machineId, workspaceRefId: workspaceId, directory: rootPath, checkoutRootPath: rootPath },
        sessionPlacement: { kind: 'in_place', workspace: { v: 2, kind: 'managed', workspaceId, serverId, controller, managedId, rootPath } },
      });
    }
    if (caller === 'host_command') {
      expect(accepted.content.workspaceTarget.project.directory).toBe(requesterFolder);
      expect(accepted.content.materializedLeaves).toMatchObject([{ blockId: 'command', kind: 'action',
        actionInput: { command: 'printf QA_RUNS_A_COMMAND_ADMISSION' },
        actionContract: { inputSchema: expect.any(Object), outputSchema: expect.any(Object) } }]);
    } else if (caller === 'host_explicit_participant') {
      expect(accepted.content.materializedLeaves).toMatchObject([{ blockId: 'review', participantBindings: {
        selections: [{ participant: { kind: 'session', session: { serverId: 'profile',
          sessionId: 'c123456789012345678901235' } } }],
      } }]);
    } else {
      expect(accepted.content.materializedLeaves).toMatchObject([{ role: { roleId: 'scout',
        instructions: roleInstructionsFromTextV1('Use the admitted Workflow Account.'), engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } } }]);
    }
    if (caller === 'host_without_mode') expect(accepted.content.authorization).toMatchObject({
      principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only',
    });
    // An originless Account start has no bound Session. Resolving cli-global
    // as a tag scans the Account's Session history and cannot supply defaults.
    expect(http.post.mock.calls.filter(([url]) => String(url).includes('/v2/sessions/'))).toEqual([]);
    expect(http.get.mock.calls.filter(([url]) => String(url).includes('/v2/sessions')).map(([url]) =>
      new URL(String(url)).pathname)).toEqual(caller === 'host_explicit_participant'
      ? ['/v2/sessions/c123456789012345678901235', '/v2/sessions/c123456789012345678901234'] : []);
    WorkflowActionOutputSchemasV1['workflow.run.start'].parse(await admission);
    if (discussionOrigin) {
      expect(admitted).toMatchObject({ origin: { kind: 'direct', discussion: {
        discussion: { serverId: 'srv_fresh_home', discussionId: 'discussion-1' }, messageId: 'question-1', throughSeq: 2,
      } } });
    }
    if (caller === 'host_explicit_participant') {
      const reviewRound = { reviewId: 'review', roundOrdinal: 1 };
      const selectedSession = { serverId: 'profile', sessionId: 'c123456789012345678901235' };
      const review = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({
        sessionId: context.defaultSessionId, scope: 'repository', instructions: 'Review the changes',
        reviewers: [{ kind: 'session', session: selectedSession }],
      }), reviewRound);
      const runId = '77777777-7777-4777-8777-777777777779';
      const input = WorkflowActionInputSchemasV1['workflow.run.start'].parse({ runId,
        source: { kind: 'inline', definition: review.definition }, inputs: review.inputs });
      const result = await deps.workflowAction!({ actionId: 'workflow.run.start', input, context });
      expect(result, JSON.stringify(result)).toMatchObject({ admission: 'created' });
      const admitted = http.post.mock.calls.find(([, body]) => body.operation === 'admit' && body.runId === runId)?.[1];
      expect(admitted).toBeDefined();
      const snapshot = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(admitted.acceptedEnvelope) });
      expect(snapshot.kind).toBe('available');
      if (snapshot.kind !== 'available') throw new Error('The admitted Workflow snapshot could not be opened');
      const { materializedLeaves } = snapshot.content;
      expect(materializedLeaves.find(leaf => leaf.blockId === 'settle')).toMatchObject({
        kind: 'action', actionId: REVIEW_SETTLE_ROUND_ACTION_ID_V1,
        actionContract: { inputSchema: expect.any(Object), outputSchema: expect.any(Object) },
      });
      expect(materializedLeaves.find(leaf => leaf.blockId === 'step-1-reviewer-1')).toMatchObject({
        participantBindings: { selections: [{ participant: { kind: 'session', session: selectedSession } }] },
      });
      const cli = { surface: 'cli', authority: 'account_automation' } as const;
      const ordinary = createActionExecutor(deps);
      await expect(ordinary.execute('action.spec.get', { id: REVIEW_SETTLE_ROUND_ACTION_ID_V1 }, cli))
        .resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
      await expect(ordinary.execute(REVIEW_SETTLE_ROUND_ACTION_ID_V1, { reviewRound, reviewerResults: [] }, cli))
        .resolves.toMatchObject({ ok: false, errorCode: 'action_disabled' });
    }
  });
  it.each([true, false])('requires readable Account role overrides only when Start consumes a Role (consumed: %s)', async (consumed) => {
    const lease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
    });
    await lease.release();
    const diagnostic = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const get = http.get.getMockImplementation()!;
    let catalogRead = false;
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (url.includes('/v1/artifacts?')) return readEmptyPlainArtifactListFixture(url, 'account-1');
      if (url.endsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)) {
        catalogRead = true;
        return { status: 200, data: PromptLibraryRowsListResponseV1Schema.parse({ status: 'unavailable', reason: 'invalid-stored-content' }) };
      }
      return get(url);
    });
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      resolveServerFeaturesSnapshot: () => enabledFeatures as never, sessionId: 'cli-global', mode: 'plain', ctx: null });
    const actions = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"wait": Object.keys(ActionSurfaceSchema.shape), "workflow.run.get": Object.keys(ActionSurfaceSchema.shape), "workflow.run.list": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...deps });
    const result = await actions.execute('workflow.run.start', {
      runId: '11111111-1111-4111-8111-111111111111', source: { kind: 'inline', definition: {
        version: 1, defaults: consumed ? { roleId: 'scout' } : {},
        ...(consumed ? { roles: [{ roleId: 'scout', runsAs: { kind: 'session' },
          engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } }] } : {}), blocks: [{ kind: 'wait', id: 'wait',
          document: { text: 'Continue', references: [], attachments: [] } }],
      } },
    }, { surface: 'ui', authority: 'present_user', externalActionTarget: { kind: 'machine', machineId: 'machine-1',
      project: { machineId: 'machine-1', directory: tmpdir() } } });
    expect(catalogRead, JSON.stringify(result)).toBe(consumed);
    if (!consumed) {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created' } });
      expect(http.post.mock.calls.some(([, body]) => body.operation === 'admit')).toBe(true);
      expect(diagnostic.mock.calls.some(([message]) => String(message).includes('workflow_action_failure'))).toBe(false);
      return;
    }
    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ ok: false, errorCode: 'content_unavailable',
      details: { reason: 'account_role_overrides_unavailable' } });
    expect(http.post.mock.calls.some(([, body]) => body.operation === 'admit')).toBe(false);
    const events = diagnostic.mock.calls.flatMap(([message]) => {
      try { const parsed: unknown = JSON.parse(message); return parsed && typeof parsed === 'object'
        && 'event' in parsed && parsed.event === 'workflow_action_failure' ? [parsed] : []; }
      catch { return []; }
    });
    expect(events).toEqual([{ event: 'workflow_action_failure', errorCode: 'content_unavailable',
      originalCode: 'account_role_overrides_unavailable', httpStatus: null, operation: 'workflow.run.start', durationMs: expect.any(Number) }]);
  });

  it.each([
    { kind: 'authorization', status: 403, code: 'discussion_read_denied' },
    { kind: 'storage', status: 503, code: 'database_transaction_timeout' },
    { kind: 'malformed_content', status: 200, code: null },
    { kind: 'missing_content', status: 200, code: 'not_found' },
  ])('preserves the Discussion owner cause through Workflow origin preparation ($kind)', async ({ kind, status, code }) => {
    const lease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
    });
    await lease.release();
    const get = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (url.includes('/v1/artifacts?')) return readEmptyPlainArtifactListFixture(url, 'account-1');
      if (url.endsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)) return { status: 200, data: PromptLibraryRowsListResponseV1Schema.parse({
        status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
          content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })),
      }) };
      return get(url);
    });
    // Home HTTP is the boundary. Discussion decoding, committed-message reads,
    // Workflow origin preparation and the public failure projector stay real.
    http.request.mockImplementation(async (request: { url: string }) => {
      if (status !== 200) return { status, data: code === 'database_transaction_timeout'
        ? { error: code, statusCode: 503, transactionOutcome: 'rolled_back' } : { error: code } };
      const message = { id: 'question-1', discussionId: 'discussion-1', localId: 'question-local', seq: 2,
        authorAccountId: 'account-1', accountActor: { v: 1, accountId: 'account-1', profile: null },
        producerV1: null, content: { t: 'plain', v: { v: 1, parts: [{ t: 'invalid-part' }] } },
        mentionedAccountIds: [], createdAt: 1 };
      if (new URL(request.url).pathname === '/v1/discussions/discussion-1') return { status: 200, data: { discussion: {
        id: 'discussion-1', ownerAccountId: 'account-1', encryptionMode: 'plain', anchor: null,
        access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: 'create-local',
        titleContent: { t: 'plain', v: { v: 1, title: 'Review' } }, latestMessage: {
          id: message.id, localId: message.localId, seq: message.seq, authorAccountId: message.authorAccountId,
          accountActor: message.accountActor, producerV1: message.producerV1, createdAt: message.createdAt,
        }, messageSeq: 2, lastReadSeq: 0, unreadCount: 1, unreadMentionCount: 0, recentAuthorAccountIds: ['account-1'],
        archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true, restore: false,
          askAgent: true, sendToSession: true, manageAccess: true, leave: false },
      } } };
      if (new URL(request.url).pathname === '/v1/discussions/discussion-1/messages') return { status: 200,
        data: { messages: kind === 'missing_content' ? [] : [message], hasMoreOlder: false, messageSeq: 2 } };
      throw new Error('unexpected_discussion_http');
    });
    const features = { ...enabledFeatures, features: FeaturesResponseSchema.parse({ ...enabledFeatures.features,
      features: { ...enabledFeatures.features.features, sessions: { enabled: true, conversations: { enabled: true } },
        sharing: { enabled: true, session: { enabled: true } } },
    }) };
    const deps = createCliActionDeps({ token: workflowAccountPersonToken,
      credentials: { token: workflowAccountPersonToken, encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'profile', serverIdentityId: 'srv_masked_home', serverHttpBaseUrl: 'https://workflow-cause.example.invalid',
      resolveServerFeaturesSnapshot: () => features, sessionId: 'cli-global', mode: 'plain', ctx: null });
    const result = await deps.workflowAction!({ actionId: 'workflow.run.start', input: {
      runId: '77777777-7777-4777-8777-777777777779', source: { kind: 'inline', definition: { version: 1,
        blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }] } },
      origin: { kind: 'discussion', discussion: { serverId: 'srv_masked_home', discussionId: 'discussion-1' },
        addressingMessageId: 'question-1' }, onComplete: { kind: 'originating_discussion' },
    }, context: { serverId: 'profile', surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      callerPermissionMode: 'default', externalActionTarget: { kind: 'machine', machineId: 'machine-1',
        project: { machineId: 'machine-1', directory: tmpdir() } } } });
    if (code === null) expect(result).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
    else expect(result).toMatchObject({ ok: false,
      errorCode: status === 403 ? 'run_access_denied' : status === 200 ? 'content_unavailable' : 'storage_unavailable',
      failureCause: { errorCode: code } });
    expect(http.request).toHaveBeenCalled();
    expect(http.post.mock.calls.some(([, body]) => body.operation === 'admit')).toBe(false);
  });

  it('retains the original storage cause in one content-free daemon diagnostic', async () => {
    const diagnostic = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    http.post.mockRejectedValue(Object.assign(new Error('private SQL, token and prompt'), {
      code: 'ERR_BAD_RESPONSE', response: { status: 503, data: { error: 'private database body' } },
      config: { headers: { Authorization: 'private-token' } },
    }));
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      resolveServerFeaturesSnapshot: () => enabledFeatures as never, sessionId: 'cli-global', mode: 'plain', ctx: null });
    const result = await deps.workflowAction!({ actionId: 'workflow.run.cancel',
      input: { runId: '11111111-1111-4111-8111-111111111111', expectedRevision: 0 }, context: { surface: 'cli' } });
    expect(result).toMatchObject({ ok: false, errorCode: 'storage_unavailable' });
    const events = diagnostic.mock.calls.flatMap(([message]) => {
      try { const parsed = JSON.parse(message); return parsed.event === 'workflow_action_failure' ? [parsed] : []; }
      catch { return []; }
    });
    expect(events).toEqual([{ event: 'workflow_action_failure', errorCode: 'storage_unavailable',
      originalCode: 'ERR_BAD_RESPONSE', httpStatus: 503, operation: 'cancel', durationMs: expect.any(Number) }]);
    expect(events[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(events)).not.toMatch(/private/);
  });
  const enabledFeatures = {
    status: 'ready' as const,
    provenance: 'authenticated' as const,
    features: FeaturesResponseSchema.parse({
      features: { automations: { enabled: true }, workflows: { enabled: true } },
      capabilities: {},
    }),
  };
  beforeEach(() => {
    machineRpc.mockReset();
    sessionRpc.mockReset();
    http.request.mockReset();
    http.put.mockReset();
    http.delete.mockReset();
    signedRootAction.mockReset().mockResolvedValue({ ok: true, result: {} });
    http.get.mockReset().mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'account-1' } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
        updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
      } };
      throw new Error(`unexpected_get:${url}`);
    });
    http.post.mockReset().mockImplementation(async (_url: string, body: Readonly<Record<string, unknown>>) => {
      if (body.operation === 'get') {
        if (body.prepareAdmission) return { data: { run: null, keyCensus: {
          runId: body.runId, ownerAccountId: 'account-1', visibleTeamId: null, encryptionMode: 'plain', access: 'owner',
          ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
          dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
        } } };
        throw Object.assign(new Error('not found'), { response: { status: 404 } });
      }
      if (body.operation === 'admit') return { data: { kind: 'created', run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
        id: body.runId, origin: { kind: 'direct', originSessionId: 'session-1' }, state: 'queued', revision: 0,
        machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        availability: { pause: true, resumeBoundary: false,
           restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      } } };
      throw new Error(`unexpected_post:${String(body.operation)}`);
    });
  });

  it('resolves a Session-relative workspace in the CLI Workflow family', async () => runWithServerHttpBaseUrl('https://workflow-local.test', async () => {
    const lease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
    });
    await lease.release();
    const sessionId = 'c123456789012345678901234';
    const metadata = { machineId: 'machine-1', path: 'relative/repo',
      sessionWorkspaceLocationV1: { v: 1, machineId: 'machine-1', agentPath: 'relative/repo', machinePath: tmpdir() } };
    const get = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (url.endsWith('/v2/account/settings/history')) return { status: 200, data: { snapshots: [] } };
      if (url.includes('/v1/artifacts?')) return readEmptyPlainArtifactListFixture(url, 'account-1');
      if (url.endsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)) return { status: 200, data: PromptLibraryRowsListResponseV1Schema.parse({
        status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
          content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })),
      }) };
      if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify(metadata),
      }) } };
      return get(url);
    });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: resolveAccountSettingsScopeKey({ token: workflowAccountPersonToken }),
      promptLibraryCatalog: { status: 'ready', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ revision: 1,
        record: PromptLibraryRecordV1Schema.parse(emptyPromptLibraryRecordV1(key)) })), tombstones: [], diagnostics: [] },
    });
    const { getActiveAccountSettingsSnapshotLifetimeToken } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    const lifetimeBefore = getActiveAccountSettingsSnapshotLifetimeToken();
    const credentialCurrent = vi.fn(async () => true);
    const deps = createCliActionDeps({ token: workflowAccountPersonToken,
      credentials: { token: workflowAccountPersonToken, encryption: null, credentialProvenance: 'stored_session' },
      serverId: 'profile', serverIdentityId: 'home', serverHttpBaseUrl: 'https://workflow-local.test', runtimeActionMachineId: 'machine-1',
      externalActionMachineInstallationId: 'installation', isCredentialCurrent: credentialCurrent,
      sessionId, rawSession: { machineId: metadata.machineId, path: metadata.path },
      getCurrentSessionMetadata: () => metadata,
      resolveServerFeaturesSnapshot: () => enabledFeatures, mode: 'plain', ctx: null });
    const runId = '77777777-7777-4777-8777-777777777778';
    const input = { runId, source: { kind: 'inline' as const, definition: { version: 1 as const, blocks: [
      { kind: 'wait' as const, id: 'review', document: { text: 'Review', references: [], attachments: [] } },
    ] } } };
    const result = await deps.workflowAction!({ actionId: 'workflow.run.start', input,
      context: { surface: 'cli', authority: 'present_user', defaultSessionId: sessionId } });
    expect(result, JSON.stringify(result)).toMatchObject({ admission: 'created' });
    const admitted = http.post.mock.calls.find(([, body]) => body.operation === 'admit')?.[1];
    expect(admitted).toBeDefined();
    const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(admitted.acceptedEnvelope) });
    expect(accepted, JSON.stringify({ nativeCurrentnessReads: credentialCurrent.mock.calls.length,
      heldAccountLifetimeCurrent: lifetimeBefore === getActiveAccountSettingsSnapshotLifetimeToken() })).toMatchObject({ kind: 'available', content: {
      workspaceTarget: {
      project: { machineId: 'machine-1', directory: tmpdir() },
    } } });
  }));

  it('reaches Workflow storage through the public Session-bound CLI without fetching features twice', async () => {
    const diagnostics = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const sessionId = 'c123456789012345678901234';
    const credentials = { token: workflowAccountPersonToken, encryption: null };
    const receiver = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
      sessionId: 'cli-global', mode: 'plain', ctx: null, resolveServerFeaturesSnapshot: () => enabledFeatures }));
    // The private daemon HTTP endpoint is the process boundary. Its Workflow
    // executor and storage adapter stay real beneath the transport double.
    signedRootAction.mockImplementation(async request => receiver.execute(request.actionId, request.input, { surface: 'cli' }));
    const baseGet = http.get.getMockImplementation()!;
    let featureReads = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      if (!String(url).endsWith('/v1/features/authenticated')) throw new Error('unexpected_feature_url');
      featureReads += 1;
      return new Response(JSON.stringify(enabledFeatures.features), { status: 200 });
    }));
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (url.endsWith('/v2/account/settings/history')) return { status: 200, data: { snapshots: [] } };
      if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine-1', path: '/repo' }),
      }) } };
      return baseGet(url);
    });
    const output = captureConsoleJsonOutput();
    const exitCode = process.exitCode;
    try {
      await cmdSessionActionsExecute(['actions', 'execute', sessionId, 'workflow.run.get', '--input-json', JSON.stringify({
        runId: '77777777-7777-4777-8777-777777777778',
      }), '--json'], { readCredentialsFn: async () => credentials });
      expect(output.json(), JSON.stringify({ diagnostics: diagnostics.mock.calls
        .filter(([line]) => typeof line === 'string' && line.startsWith('{"event":"workflow_action_failure"')),
        reads: http.get.mock.calls.map(([url]) => new URL(url).pathname),
        operations: http.post.mock.calls.map(([, body]) => body.operation) }))
        .toMatchObject({ ok: false, error: { code: 'run_not_found' } });
      expect(featureReads).toBe(1);
      expect(http.post.mock.calls.filter(([, body]) => body.operation === 'get')).toHaveLength(1);
    } finally {
      output.restore();
      process.exitCode = exitCode;
    }
  });

  it.each([
    { carrier: 'API', homeMcp: undefined, errorCode: 'client_required' },
    { carrier: 'Home MCP', homeMcp: true, errorCode: 'e2ee_machine_required' },
  ] as const)('refuses a keyless external Workflow schedule over $carrier with its custody cause before writing', async ({ homeMcp, errorCode }) => {
    const actionId = 'workflow.definition.create';
    const definitionId = 'c0cc39e1-a511-4168-a533-ff1f4f28a473';
    const triggerId = '7dc5735c-2924-4a63-ae9a-bd025ab40fdd';
    const machineId = 'schedule-machine';
    const homeId = 'srv_composer';
    const serverHttpBaseUrl = 'http://workflow-home.test';
    const app = Fastify();
    onTestFinished(() => app.close());
    registerAccountHomeHttp(app, { accountId: 'account-1', serverId: homeId, encryptionMode: 'e2ee' });
    const artifacts = registerPlainArtifactRoutes(app, 'account-1');
    const writes: string[] = [];
    app.addHook('onRequest', (request, _reply, done) => {
      if (request.method === 'POST' && (request.url === '/v1/artifacts' || request.url.startsWith('/v3/automations'))) {
        writes.push(request.url);
      }
      done();
    });
    const inject = async (method: 'GET' | 'POST', url: string, payload?: object) => {
      const target = new URL(url);
      const response = await app.inject({ method, url: target.pathname + target.search, ...(payload ? { payload } : {}) });
      return { status: response.statusCode, data: response.json() };
    };
    http.get.mockImplementation((url: string) => inject('GET', url));
    http.post.mockImplementation((url: string, data: object) => inject('POST', url, data));
    http.request.mockImplementation(({ method, url, data }: { method: 'GET' | 'POST'; url: string; data?: object }) => inject(method, url, data));

    const installation = createMachineInstallationIdentityFixture();
    const target = { kind: 'machine' as const, machineId };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-schedule-request', binding: {
      accountId: 'account-1', principalId: 'account-1', custodianAccountId: 'account-1',
      credentialId: '11111111-1111-4111-8111-111111111111',
      grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } },
      accountEncryptionMode: 'e2ee', serverIdentityId: homeId, machineId, installationId: installation.installationId,
      actionId, requestId: 'schedule-request', requestEnvelopeDigest: 'a'.repeat(43), target,
      ...(homeMcp ? { homeMcp } : {}),
    } });
    const credentials = { token: workflowAccountPersonToken, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(17) },
      credentialProvenance: 'stored_session' as const };
    const executor = createCliActionExecutorFromCredentials({ credentials, serverId: configuration.activeServerId,
      serverApiUrl: serverHttpBaseUrl, serverIdentityId: homeId, machineId, resolveServerFeaturesSnapshot: () => enabledFeatures });
    const result = await executor.execute(actionId, {
      definitionId, metadata: { title: 'Scheduled review' },
      definition: { version: 1, blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review the changes', references: [], attachments: [] } }] },
      schedule: { project: { machineId, directory: '/workspace/reviews' }, triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: true,
        schedule: { kind: 'interval', everyMs: 86_400_000, scheduleExpr: null, timezone: null } } }] },
    }, { surface: homeMcp ? 'mcp' : 'api', authority: 'account_automation', actionRequestId: authorization.binding.requestId,
      actionCaller: { kind: 'host' }, externalActionTarget: target, externalActionExecutionAuthorization: authorization });
    expect(artifacts.read(definitionId)).toBeUndefined();
    expect(writes).toEqual([]);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode, effectAttempted: false,
      ...(homeMcp ? {} : { details: { requiredFact: 'api_token_encryption_access' } }) });
  });

  it.each([
    { scenario: 'arms a Project schedule without starting work', conflicts: false },
    { scenario: 'retains the saved definition after a confirmed schedule conflict', conflicts: true },
  ])('$scenario through the credentialed CLI Action', async ({ conflicts }) => {
    const definitionId = 'c0cc39e1-a511-4168-a533-ff1f4f28a473';
    const triggerId = '7dc5735c-2924-4a63-ae9a-bd025ab40fdd';
    const project = { machineId: 'schedule-machine', directory: '/workspace/reviews' };
    const schedule = { kind: 'interval' as const, everyMs: 86_400_000, scheduleExpr: null, timezone: null };
    const input = WorkflowActionInputSchemasV1['workflow.definition.create'].parse({
      definitionId, metadata: { title: 'Scheduled review' },
      definition: { version: 1,
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        blocks: [{ kind: 'step', id: 'review', document: { text: 'Review the changes', references: [], attachments: [] },
          result: { kind: 'text' } }] },
      schedule: { project, triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: true, schedule } }] },
    });
    const app = Fastify();
    const boundaryErrors: string[] = [];
    app.addHook('onError', async (_request, _reply, error) => { boundaryErrors.push(error.message); });
    onTestFinished(() => app.close());
    registerAccountHomeHttp(app, { accountId: 'account-1', serverId: 'srv_composer' });
    const artifacts = registerPlainArtifactRoutes(app, 'account-1');
    app.get('/v1/machines/:machineId', async (request, reply) => {
      if ((request.params as { machineId: string }).machineId !== project.machineId) {
        return reply.code(404).send({ error: 'machine_not_found' });
      }
      return { machine: { id: project.machineId, kind: 'persistent', accessClass: 'full', active: true,
        managedMachineRef: null, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
        access: { custodian: { accountId: 'account-1', displayName: 'Owner' },
          role: 'manage', resourceMode: 'plain', accessState: 'ready' },
      } };
    });
    const armed = new Map<string, ReturnType<typeof AutomationDefinitionDetailSchema.parse>>();
    app.post('/v3/automations', async (request, reply) => {
      const row = AutomationDefinitionCreateRequestSchema.parse(request.body);
      if (!row.executionRecipe) throw new Error('Expected the sealed Workflow recipe');
      expect(artifacts.read(definitionId)).toBeDefined();
      if (conflicts) return reply.code(409).send({ error: 'automation_create_conflict' });
      expect(armed.has(row.automationId)).toBe(false);
      const saved = AutomationDefinitionDetailSchema.parse({
        id: row.automationId, workflowDefinitionId: row.workflowDefinitionId ?? null, scopeSessionId: row.scopeSessionId ?? null,
        name: row.name, description: row.description ?? null, enabled: row.enabled, targetType: null, existingSessionId: null,
        templateVersion: row.executionRecipe.templateVersion, lastRunAt: null, createdAt: 1, updatedAt: 1,
        assignments: (row.assignments ?? []).map(assignment => ({ machineId: assignment.machineId,
          enabled: assignment.enabled ?? true, priority: assignment.priority ?? 0, updatedAt: 1 })),
        triggers: row.triggers.map(({ triggerId: id, trigger }) => ({
          ...trigger, id, revision: 0, createdAt: 1, updatedAt: 1, nextRunAt: 86_400_001, triggerDefinitionEnvelope: null,
        })),
        executionRecipe: row.executionRecipe,
      });
      armed.set(saved.id, saved);
      return saved;
    });
    const inject = async (method: 'GET' | 'POST', url: string, payload?: object) => {
      const target = new URL(url);
      const response = await app.inject({ method, url: target.pathname + target.search, ...(payload ? { payload } : {}) });
      return { status: response.statusCode, data: response.json() };
    };
    http.get.mockImplementation((url: string) => inject('GET', url));
    http.post.mockImplementation((url: string, data: object) => inject('POST', url, data));
    http.request.mockImplementation(({ method, url, data }: { method: 'GET' | 'POST'; url: string; data?: object }) => inject(method, url, data));

    const credentials = { token: workflowAccountPersonToken, encryption: null, credentialProvenance: 'stored_session' as const };
    const deps = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'cli-global', mode: 'plain', ctx: null,
      resolveServerFeaturesSnapshot: () => enabledFeatures });
    const execution = await createActionExecutor(deps).execute('workflow.definition.create', input,
      { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } });
    expect(boundaryErrors).toEqual([]);
    if (conflicts) {
      expect(execution, JSON.stringify(execution)).toMatchObject({ ok: false, errorCode: 'currentness_conflict', effectAttempted: true,
        workflowScheduleRecovery: { definitionId }, failureCause: { httpStatus: 409 } });
      expect(artifacts.read(definitionId)).toBeDefined();
      expect([...armed.values()]).toEqual([]);
      return;
    }
    expect(execution, execution.ok ? undefined : JSON.stringify(execution))
        .toMatchObject({ ok: true, result: { definitionId, metadata: { title: 'Scheduled review' } } });
    expect([...armed.values()]).toMatchObject([{ id: definitionId, workflowDefinitionId: definitionId, enabled: true,
      lastRunAt: null, assignments: [{ machineId: project.machineId, enabled: true }],
      triggers: [{ id: triggerId, kind: 'schedule', enabled: true, schedule, nextRunAt: 86_400_001 }] }]);
    expect([...http.post.mock.calls.map(([url]) => url), ...http.request.mock.calls.map(([request]) => request.url)]
      .filter(path => /\/runs(?:\/|$)/u.test(new URL(path).pathname))).toEqual([]);
  });

  it.each([false, true])('carries definition page trigger selection through the real CLI Automation adapter (omitted-filter control: %s)', async omitFilter => {
    const diagnostic = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const requests: Readonly<{ method: string; path: string; status: number }>[] = [];
    const ids = ['11111111-1111-4111-8111-111111111181', '11111111-1111-4111-8111-111111111182'];
    const definition = validateWorkflowDefinition({ version: 1, defaults: {}, blocks: [
      { kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } },
    ] }).normalizedDefinition!;
    const app = Fastify();
    registerAccountHomeHttp(app, { accountId: 'account-1', serverId: 'srv_summary' });
    const artifacts = registerPlainArtifactRoutes(app, 'account-1');
    for (const id of ids) artifacts.seed(id, encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1',
      definitionId: id, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Review' } }),
    encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) }));
    const row = (id: string, workflowDefinitionId: string) => ({ id, workflowDefinitionId,
      scopeSessionId: null, name: 'Triggers', description: null, enabled: true, targetType: null,
      existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
      assignments: [], triggers: [] });
    const rows = [...Array.from({ length: 2500 }, (_, index) => row(`unrelated-${index}`, 'builtin:unrelated')),
      ...ids.map((id, index) => row(`selected-${index}`, id))];
    let pages = 0, unrelatedRows = 0;
    const read = (input: Record<string, unknown>) => {
      const selected = omitFilter ? undefined : input.workflowDefinitionIds;
      const filtered = rows.filter(value => input.workflowDefinitionId !== undefined
        ? value.workflowDefinitionId === input.workflowDefinitionId
        : Array.isArray(selected) ? selected.includes(value.workflowDefinitionId) : true);
      const offset = Number(input.cursor ?? 0);
      const page = filtered.slice(offset, offset + 100);
      pages += 1;
      unrelatedRows += page.filter(value => value.workflowDefinitionId === 'builtin:unrelated').length;
      return { automations: page, nextCursor: offset + page.length < filtered.length ? String(offset + page.length) : null };
    };
    app.get('/v3/automations', async request => read(Object.fromEntries(new URL(request.url, 'http://fixture.test').searchParams)));
    app.post('/v3/automations/query', async request => read(request.body as Record<string, unknown>));
    const baseGet = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => {
      const target = new URL(url);
      const response = await app.inject({ method: 'GET', url: target.pathname + target.search });
      requests.push({ method: 'GET', path: target.pathname + target.search, status: response.statusCode });
      return response.statusCode === 404 ? baseGet(url) : { status: response.statusCode, data: response.json() };
    });
    http.post.mockImplementation(async (url: string, body: Record<string, unknown>) => {
      const response = await app.inject({ method: 'POST', url: new URL(url).pathname, payload: body });
      requests.push({ method: 'POST', path: new URL(url).pathname, status: response.statusCode });
      return { status: response.statusCode, data: response.json() };
    });
    try {
      const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
        resolveServerFeaturesSnapshot: () => enabledFeatures, sessionId: 'cli-global', mode: 'plain', ctx: null });
      const result = await createActionExecutor(deps).execute('workflow.definition.list', { limit: 2 },
        { surface: 'cli', authority: 'present_user' });
      expect(result, JSON.stringify({ result, requests, diagnostics: diagnostic.mock.calls })).toMatchObject({ ok: true });
      if (!result.ok) throw new Error('Expected a readable definition page');
      const page = WorkflowActionOutputSchemasV1['workflow.definition.list'].parse(result.result);
      expect(page.definitions.map(value => value.definitionId)).toEqual([...ids].reverse());
      expect({ pages, unrelatedRows }).toEqual(omitFilter
        ? { pages: 26, unrelatedRows: 2500 } : { pages: 1, unrelatedRows: 0 });
    } finally { await app.close(); }
  });

  it.each(['machine', 'exact'] as const)('lists a retained Run through Project-scoped CLI Action wiring (%s selection)', async selection => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const project = { machineId: 'machine-1', directory: '/repo' };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: { version: 1, defaults: {},
      blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: project.machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error(`snapshot_fixture_failed:${accepted.error.code}`);
    const snapshot = {
      run: WorkflowRunSummaryV1Schema.parse({ sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
        id: runId, origin: { kind: 'direct' }, state: 'queued', revision: 0, machineId: project.machineId,
        workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }),
      ...sealWorkflowRunAcceptedEnvelopesV1({
        mode: 'plain', accountId: 'account-1', runId, acceptedSnapshot: accepted.snapshot }),
      checkpointEnvelope: null, resultEnvelope: null,
      keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: 'account-1', visibleTeamId: null,
        encryptionMode: 'plain', access: 'owner', ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] }),
    };
    const requests: unknown[] = [];
    http.post.mockImplementation(async (_url: string, body: Readonly<Record<string, unknown>>) => {
      if (body.operation === 'get') return { data: snapshot };
      if (body.operation === 'invocations.list') return { data: { invocations: [] } };
      if (body.operation !== 'list') throw new Error(`unexpected:${String(body.operation)}`);
      requests.push(body.request);
      return { data: { runs: [snapshot.run], displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
        keyCensusByRunId: { [runId]: snapshot.keyCensus } } };
    });
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      resolveServerFeaturesSnapshot: () => enabledFeatures as never, sessionId: 'cli-global', mode: 'plain', ctx: null });
    const actions = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"workflow.trigger.add": Object.keys(ActionSurfaceSchema.shape), "notifications.notify_me": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...deps });
    const context = { surface: 'cli' as const, authority: 'present_user' as const,
      externalActionTarget: { kind: 'machine' as const, machineId: project.machineId, project } };
    await expect(actions.execute('workflow.run.get', { runId }, context))
      .resolves.toMatchObject({ ok: true, result: { run: { id: runId } } });
    const input = selection === 'machine' ? { machineId: project.machineId } : { runIds: [runId] };
    const listed = await actions.execute('workflow.run.list', input, context);
    expect(listed).toMatchObject({ ok: true, result: { runs: [{ id: runId, where: project }] } });
    if (!listed.ok) throw new Error(listed.errorCode);
    WorkflowActionOutputSchemasV1['workflow.run.list'].parse(listed.result);
    expect(requests).toEqual([{ ...input, machineId: project.machineId }]);
    if (selection === 'machine') {
      const get = http.get.getMockImplementation()!;
      http.get.mockImplementation(async (url: string) => {
        if (url.endsWith('/v1/account/encryption/currentness')) {
          throw Object.assign(new Error('request timed out'), { code: 'ECONNABORTED' });
        }
        return get(url);
      });
      await expect(actions.execute('workflow.run.get', { runId }, context))
        .resolves.toMatchObject({ ok: false, errorCode: 'storage_unavailable' });
    }
  });

  it('schedules a bundled Workflow using the selected Project Machine source from a cold terminal', async () => {
    const credentials = { token: workflowAccountPersonToken, encryption: null };
    const project = { machineId: 'machine-1', directory: '/machine/repo' };
    const identity = { pluginId: 'happier.fixture', localId: 'weekly-review' };
    const workflow = 'plugin:happier.fixture/weekly-review';
    const definition = { id: identity.localId, title: 'Weekly review', definition: { version: 1,
      blocks: [{ kind: 'action', id: 'check', actionId: 'notifications.notify_me',
        input: { message: { kind: 'literal', value: 'Review complete' } } }],
    } };
    let saved: ReturnType<typeof AutomationDefinitionDetailSchema.parse> | undefined;
    const baseGet = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => {
      if (url.includes('/v3/automations?')) {
        const automations = saved ? [{ ...saved, triggers: saved.triggers.map(({ triggerDefinitionEnvelope, ...trigger }) => trigger) }] : [];
        return { status: 200, data: { automations, nextCursor: null } };
      }
      if (url.endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: {
        id: project.machineId, kind: 'persistent', accessClass: 'full', active: true, revokedAt: null, replacedByMachineId: null,
        metadata: JSON.stringify({ machineId: project.machineId }), metadataVersion: 1,
        daemonState: '{}', daemonStateVersion: 1,
        access: { custodian: { accountId: 'account-1', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
      } } };
      return baseGet(url);
    });
    let visibleOnMachine = true;
    machineRpc.mockImplementation(async ({ method, machineId, request }) => {
      expect(method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
      expect(machineId).toBe(project.machineId);
      expect(request).toEqual({ machineId, selection: 'workflowSource', workflowSource: identity });
      const id = buildQualifiedPluginContributionKey(identity);
      return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {
        workflows: { family: 'workflows', entriesById: visibleOnMachine ? { [id]: {
          id, pluginId: identity.pluginId, pluginVersion: '1.0.0', definition,
        } } : {} },
      }, installedPackagesById: {}, agentsById: {}, actionsById: {}, resourcesById: {}, settingsById: {}, diagnostics: [] } };
    });
    // Workflow trigger reads ask the Home for the admitted hosted Workflow Site.
    const hostedWorkflowSite = `?${AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY}=1`;
    http.post.mockImplementation(async (url: string) => {
      expect(url.endsWith(`/v3/automations/query${hostedWorkflowSite}`), url).toBe(true);
      return { status: 200, data: { automations: saved ? [saved] : [], nextCursor: null } };
    });
    let submitted = 0;
    http.request.mockImplementation(async ({ data, method, url }: { data: unknown; method: string; url: string }) => {
      if (method === 'GET' && url.endsWith(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)) return { status: 200, data: { v: 1, rows: [] } };
      if (method === 'GET' && saved && url.endsWith(`/v3/automations/${saved.id}${hostedWorkflowSite}`)) return { status: 200, data: saved };
      expect(method).toBe('POST');
      submitted++;
      const input = AutomationDefinitionCreateRequestSchema.parse(data);
      saved = AutomationDefinitionDetailSchema.parse({
        id: input.automationId, name: input.name, description: input.description ?? null, enabled: input.enabled,
        targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
        workflowDefinitionId: input.workflowDefinitionId, scopeSessionId: null, executionRecipe: input.executionRecipe,
        assignments: input.assignments?.map(assignment => ({ ...assignment, enabled: assignment.enabled ?? true,
          priority: assignment.priority ?? 0, updatedAt: 1 })) ?? [],
        triggers: input.triggers.map(item => ({ ...item.trigger, id: item.triggerId, revision: 0,
          createdAt: 1, updatedAt: 1, remainingOccurrences: 1, nextRunAt: null, triggerDefinitionEnvelope: null })),
      });
      return { status: 200, data: saved };
    });
    const deps = createCliActionDeps({ token: credentials.token, credentials,
      resolveServerFeaturesSnapshot: () => enabledFeatures, sessionId: 'cli-global', mode: 'plain', ctx: null });
    const executor = createActionExecutor({
      ...deps,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings,
        approvalWaivedSurfaces: { ...context.actionsSettings?.approvalWaivedSurfaces, 'workflow.trigger.add': ['cli'] },
      }),
    });
    const request = {
      project, workflow, trigger: { kind: 'schedule', enabled: true,
        schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } },
    };
    const response = await executor.execute('workflow.trigger.add', request, { surface: 'cli', authority: 'present_user' });
    expect(response, JSON.stringify(response)).toMatchObject({
      ok: true, result: { set: { target: { kind: 'workflow', ref: workflow }, project, health: 'available' } },
    });
    expect(machineRpc).toHaveBeenCalledTimes(1);
    const sourceGone = () => executor.execute('workflow.trigger.list', { scope: 'account_source_unavailable' },
      { surface: 'cli', authority: 'present_user' });
    const available = await sourceGone();
    expect(available, JSON.stringify(available)).toMatchObject({ ok: true, result: { sets: [] } });
    visibleOnMachine = false;
    await expect(sourceGone()).resolves.toMatchObject({ ok: true, result: { sets: [
      { automationId: saved?.id, health: 'source_unavailable' },
    ] } });
    const refused = await executor.execute('workflow.trigger.add', request, { surface: 'cli', authority: 'present_user' });
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'source_unavailable' });
    expect(submitted).toBe(1);
  });

  it('saves a paused Session Automation in the mapped Machine workspace', async () => {
    const sessionId = 'c' + '2'.repeat(24);
    const project = { machineId: 'machine-1', directory: '/machine/repo' };
    let savedRow: ReturnType<typeof AutomationDefinitionDetailSchema.parse> | undefined;
    const credentials = { token: workflowAccountPersonToken, encryption: null };
    const baseGet = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => {
      if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, active: false, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: project.machineId,
          path: 'relative/repo', sessionWorkspaceLocationV1: { v: 1, machineId: project.machineId,
            agentPath: 'relative/repo', machinePath: project.directory } }),
      }) } };
      if (url.endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: {
        id: 'machine-1', kind: 'persistent', accessClass: 'full', active: true, revokedAt: null, replacedByMachineId: null,
        metadata: JSON.stringify({ machineId: 'machine-1' }), metadataVersion: 1,
        daemonState: '{}', daemonStateVersion: 1,
        access: { custodian: { accountId: 'account-1', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
      } } };
      if (url.includes('/v3/automations?')) return { status: 200, data: { automations: [], nextCursor: null } };
      return baseGet(url);
    });
    http.request.mockImplementation(async ({ data, method }: { data: unknown; method: string }) => {
      if (method === 'GET') return { status: 200, data: savedRow };
      if (method === 'PUT') {
        if (!savedRow) throw new Error('trigger_was_not_saved');
        const input = AutomationDefinitionReconcileRequestSchema.parse(data);
        savedRow = { ...savedRow, templateVersion: savedRow.templateVersion + 1,
          triggers: savedRow.triggers.filter(trigger => !input.removedTriggers?.some(item => item.triggerId === trigger.id)) };
        return { status: 200, data: savedRow };
      }
      const input = AutomationDefinitionCreateRequestSchema.parse(data);
      savedRow = AutomationDefinitionDetailSchema.parse({
        id: input.automationId, name: input.name, description: input.description ?? null, enabled: input.enabled,
        targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
        workflowDefinitionId: null, scopeSessionId: sessionId, executionRecipe: input.executionRecipe,
        assignments: input.assignments?.map(assignment => ({ ...assignment, enabled: assignment.enabled ?? true,
          priority: assignment.priority ?? 0, updatedAt: 1 })) ?? [],
        triggers: input.triggers.map(item => ({ ...item.trigger, id: item.triggerId, revision: 0,
          createdAt: 1, updatedAt: 1, remainingOccurrences: 1, nextRunAt: null, triggerDefinitionEnvelope: null })),
      });
      return { status: 200, data: savedRow };
    });
    const deps = createCliActionDeps({ token: credentials.token, credentials,
      resolveServerFeaturesSnapshot: () => enabledFeatures, sessionId: 'cli-global', mode: 'plain', ctx: null });
    const executor = createActionExecutor({
      ...deps,
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings,
        approvalWaivedSurfaces: { ...context.actionsSettings?.approvalWaivedSurfaces,
          'workflow.run.get': Object.keys(ActionSurfaceSchema.shape), 'workflow.trigger.add': ['cli'],
        },
      }),
    });
    const result = await executor.execute('workflow.trigger.add', {
      lifetimeSession: { sessionId }, project, target: { kind: 'inline', definition: { version: 1, blocks: [{ kind: 'action', id: 'notify',
        actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Ready' } } }] } },
      trigger: { kind: 'schedule', enabled: false,
        schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } },
    }, { surface: 'cli', authority: 'present_user' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { set: { project, triggers: [{ enabled: false }] } } });
    if (!savedRow) throw new Error('trigger_was_not_saved');
    const triggerId = savedRow.triggers[0]!.id;
    const scheduledFor = 1;
    const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } });
    const runId = '11111111-1111-4111-8111-111111111111';
    const run = WorkflowRunSummaryV1Schema.parse({ id: runId, ownerAccountId: 'account-1',
      sourceArtifactId: null, visibleTeamId: null, automationScopeSessionId: sessionId,
      origin: { kind: 'automation', automationId: savedRow.id, originSessionId: 'watched-other-session',
        cause: { kind: 'trigger', triggerId, triggerRevision: 0, triggerKind: 'schedule',
          occurrenceKey, occurredAt: scheduledFor, evidence: { scheduledFor } } },
      state: 'running', revision: 1, machineId: project.machineId, workflowCustodyState: 'pending',
      originDeliveryAckRevision: null, attentionRequired: false, failureUnseen: false,
      invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true,
        inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
    http.post.mockImplementation(async (_url: string, body: Readonly<Record<string, unknown>>) => {
      if (body.operation === 'get' && body.runId === runId) return { data: { run } };
      throw new Error('unexpected_cleanup_read');
    });
    await expect(executor.execute('workflow.trigger.remove', { automationId: savedRow.id, triggerId }, {
      surface: 'agent', actionCaller: { kind: 'workflowRun', runId,
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' } },
    })).resolves.toMatchObject({ ok: true, result: { set: { automationId: savedRow.id, triggers: [] } } });
  });

  it.each(['session', 'detached', 'workflow', 'wrong_run', 'invalid_response', 'transport_failure', 'wrong_machine'] as const)(
    'arms a lifecycle trigger through production Run observation (%s)', async (scenario) => {
    const sessionId = 'c' + '2'.repeat(24);
    const runId = scenario === 'workflow' ? '11111111-1111-4111-8111-111111111111' : 'run-observed';
    const credentials = { token: workflowAccountPersonToken, encryption: null };
    const baseGet = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => {
      if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, active: true, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine-1', path: '/repo' }),
      }) } };
      if (url.endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: {
        id: 'machine-1', kind: 'persistent', accessClass: 'full', active: true, revokedAt: null, replacedByMachineId: null,
        metadata: JSON.stringify({ machineId: 'machine-1' }), metadataVersion: 1,
        daemonState: '{}', daemonStateVersion: 1,
        access: { custodian: { accountId: 'account-1', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
      } } };
      if (url.includes('/v3/automations?')) return { status: 200, data: { automations: [], nextCursor: null } };
      return baseGet(url);
    });
    const runResponse = ExecutionRunGetResponseSchema.parse({ run: {
      runId: scenario === 'wrong_run' ? 'another-run' : runId, callId: 'call', sidechainId: 'sidechain', intent: 'scm_diff_summary',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'no_tools', retentionPolicy: 'resumable',
      runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
      lifecycle: { v: 1, state: 'current' },
    } });
    const observe = async () => {
      if (scenario === 'transport_failure') return { ok: false, errorCode: 'execution_run_target_unavailable' };
      return scenario === 'invalid_response' ? { run: {} } : runResponse;
    };
    sessionRpc.mockImplementation(observe);
    machineRpc.mockImplementation(observe);
    const controller = new AbortController();
    let observedSignal: AbortSignal | undefined;
    if (scenario === 'workflow') {
      const app = Fastify({ ajv: { customOptions: { removeAdditional: false } } });
      onTestFinished(() => app.close());
      // Mirror the real workflow-storage GET HTTP contract: transport cancellation is not stored input.
      app.post('/v3/automations/runs/workflow-storage', { schema: { body: { type: 'object', additionalProperties: false,
        required: ['operation', 'runId'], properties: { operation: { const: 'get' }, runId: { type: 'string' } },
      } } }, async () => ({ run: WorkflowRunSummaryV1Schema.parse({
        id: runId, ownerAccountId: 'account-1', sourceArtifactId: null, visibleTeamId: null,
        origin: { kind: 'direct' }, state: 'queued', revision: 1, machineId: 'machine-1', workflowCustodyState: 'pending',
        originDeliveryAckRevision: null, finishedAt: null,
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null,
        availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }) }));
      http.post.mockImplementation(async (url: string, body: unknown, config: { signal?: AbortSignal }) => {
        const response = await app.inject({ method: 'POST', url: new URL(url).pathname, payload: JSON.stringify(body),
          headers: { 'content-type': 'application/json' } });
        if (response.statusCode !== 200) throw Object.assign(new Error('invalid storage request'), { response: { status: response.statusCode } });
        observedSignal = config.signal;
        return { status: response.statusCode, data: response.json() };
      });
    }
    http.request.mockImplementation(async ({ data }: { data: unknown }) => {
      const input = AutomationDefinitionCreateRequestSchema.parse(data);
      return { status: 200, data: AutomationDefinitionDetailSchema.parse({
        id: input.automationId, name: input.name, description: input.description ?? null, enabled: input.enabled,
        targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
        workflowDefinitionId: null, scopeSessionId: null, executionRecipe: input.executionRecipe,
        assignments: input.assignments?.map(assignment => ({ ...assignment, enabled: assignment.enabled ?? true,
          priority: assignment.priority ?? 0, updatedAt: 1 })) ?? [],
        triggers: input.triggers.map(item => ({ ...item.trigger, id: item.triggerId, revision: 0,
          createdAt: 1, updatedAt: 1, remainingOccurrences: 1, status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: null })),
      }) };
    });
    const deps = createCliActionDeps({ token: credentials.token, credentials,
      resolveServerFeaturesSnapshot: () => enabledFeatures as never, sessionId: 'cli-global', mode: 'plain', ctx: null });
    const actions = createActionExecutor({ ...deps });
    const result = await actions.execute('workflow.trigger.add', {
      project: { machineId: 'machine-1', directory: '/repo' },
      target: { kind: 'inline', definition: { version: 1, blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
        input: { message: { kind: 'literal', value: 'Walkthrough complete' } } }] } },
      trigger: { kind: 'runLifecycle', enabled: true, condition: 'terminal', source: scenario === 'workflow' ? { kind: 'workflow_run', runId } : { kind: 'execution_run',
        machineId: scenario === 'wrong_machine' ? 'foreign-machine' : 'machine-1', runId,
        ...(scenario === 'detached' ? {} : { sessionId }), observation: { kind: 'scm_diff_summary', comparisonId: 'comparison',
          resultId: 'result', output: 'walkthrough', afterRevision: 0 } } },
    }, { surface: 'ui', authority: 'present_user', signal: controller.signal });
    if (scenario === 'workflow') {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { set: { health: 'available',
        triggers: [{ kind: 'runLifecycle', source: { kind: 'workflow_run', runId } }] } } });
      expect(observedSignal?.aborted).toBe(false);
      controller.abort();
      expect(observedSignal?.aborted).toBe(true);
    } else if (scenario === 'session' || scenario === 'detached') {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { set: { health: 'available', triggers: [{ kind: 'runLifecycle',
        source: { runId, observation: { output: 'walkthrough', resultId: 'result' } } }] } } });
      expect(http.request).toHaveBeenCalled();
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'source_unavailable' });
      expect(http.request).not.toHaveBeenCalled();
    }
  });

  it.each([
    { hasSigner: true, viaSession: false, machineRouted: false, freshWait: false, unavailableWorkspace: false },
    { hasSigner: false, viaSession: false, machineRouted: false, freshWait: false, unavailableWorkspace: false },
    { hasSigner: true, viaSession: true, machineRouted: false, freshWait: false, unavailableWorkspace: false },
    { hasSigner: true, viaSession: true, machineRouted: true, freshWait: false, unavailableWorkspace: false },
    { hasSigner: true, viaSession: true, machineRouted: true, freshWait: true, unavailableWorkspace: false, credentialedFactory: true },
    { hasSigner: true, viaSession: true, machineRouted: true, freshWait: true, unavailableWorkspace: true, credentialedFactory: true },
    { hasSigner: true, viaSession: true, machineRouted: true, freshWait: true, unavailableWorkspace: false, credentialedFactory: true, missingBackend: true },
    { hasSigner: true, viaSession: true, machineRouted: true, freshWait: true, unavailableWorkspace: false, credentialedFactory: true, nullCallerPermission: true },
    { hasSigner: true, viaSession: true, machineRouted: true, freshWait: true, unavailableWorkspace: false, credentialedFactory: true, miswiredSelection: true },
    { hasSigner: true, viaSession: true, machineRouted: true, freshWait: true, unavailableWorkspace: false, credentialedFactory: true, guestSession: true },
  ])('starts or rejoins a Session Workflow with its exact installed signer ($hasSigner, Session channel: $viaSession, Machine routed: $machineRouted, fresh Wait: $freshWait, unavailable workspace: $unavailableWorkspace, missing backend: $missingBackend, null caller permission: $nullCallerPermission, guest Session: $guestSession)', async ({ hasSigner, viaSession, machineRouted, freshWait, unavailableWorkspace, credentialedFactory, missingBackend, nullCallerPermission, miswiredSelection, guestSession }) => {
    const sessionId = 'c' + '1'.repeat(24);
    const nativeSessionId = miswiredSelection ? 'foreign-selection-session' : sessionId;
    const nativeRpc = new RpcHandlerManager({ scopePrefix: nativeSessionId, encryptionMode: 'plain' });
    const nativeSession = createMutableApiSessionClientFixture({ sessionId: nativeSessionId });
    const readAppliedChildSelection = async () => ({ status: 'applied' as const,
      backendTarget: { kind: 'backend' as const, backendId: 'claude' },
      modelId: 'applied-parent-model', connectedServices: null });
    const nativeRegistration = registerExecutionRunHandlers(nativeRpc, { sessionId: nativeSessionId, cwd: '/repo', parentProvider: 'claude',
      sendAcp: async () => {}, sessionInteractionHost: { session: nativeSession, machineId: 'machine-1',
        readCurrentTurnId: () => 'turn-1',
        permissionHandler: new ProviderEnforcedPermissionHandler(nativeSession, { logPrefix: 'workflow-selection-test' }),
        readAppliedChildSelection,
      } });
    onTestFinished(() => nativeRegistration.dispose());
    sessionRpc.mockImplementation(async request => nativeRpc.invokeLocal(
      request.method.slice(`${sessionId}:`.length), request.request));
    const runId = '11111111-1111-4111-8111-111111111111';
    const directory = unavailableWorkspace ? '/missing-workflow-start-diag-workspace' : freshWait ? tmpdir() : '/repo';
    const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    {
      // Every invocation owns its admitted runtime; filtered runs cannot borrow
      // the registry left by an earlier, unrelated Workflow fixture.
      const lease = await pluginReloadController.acquireRuntimeRegistry({
        resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
      });
      await lease.release();
    }
    const identity = createMachineInstallationIdentityFixture();
    vi.spyOn(installation, 'readCurrentMachineInstallation').mockResolvedValue({ machineId: 'machine-1', identity: {
      version: 1, installationId: identity.installationId, createdAt: 0,
      publicKey: Buffer.from(identity.privateKeyBase64, 'base64url').subarray(32).toString('base64url'), privateKey: identity.privateKeyBase64,
    } });
    const credentials = { token: viaSession
      ? workflowAccountPersonToken
      : `fixture.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 0,
        provenance: { v: 1, kind: 'account', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
    let target: ExternalActionTargetV1 = { kind: 'machine' as const, machineId: 'machine-1',
      ...(machineRouted ? {} : { project: { machineId: 'machine-1', directory: '/repo' } }) };
    // The Home-minted authorization is an external boundary fact; signing and
    // verifying every actual storage request stays with the canonical owners.
    let currentAuthorization: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']> = {
      v: 1, token: 'home-execution-proof', binding: {
        serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'account-1',
        authentication: { kind: 'account', tokenEpoch: 0 }, installationId: identity.installationId,
        machineId: 'machine-1', actionId: 'workflow.run.start', requestId: 'request-1',
        requestEnvelopeDigest: 'd'.repeat(43), target,
        sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
          sourceTurnId: 'turn-1', callerPermissionMode: 'default', causalPermissionAuthority: null, requestId: 'request-1' },
        sessionActionSource: { machineId: 'machine-1', installationId: identity.installationId },
      },
    };
    const context: ActionExecutorContext = {
      surface: 'agent', authority: 'account_automation', defaultSessionId: sessionId,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      callerPermissionMode: 'default', externalActionTarget: target,
      get externalActionExecutionAuthorization() { return currentAuthorization; },
    };
    const definition = validateWorkflowDefinition({ version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: freshWait ? [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }] : ['work'],
    }).normalizedDefinition!;
    const origin = { kind: 'direct' as const, originSessionId: sessionId };
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: { definition, authoredDefinition: definition, startedBy: 'agent', workDepth: 1,
        metadata: null, frozenChildren: {}, materializedLeaves: [], source: { kind: 'inline' }, inputs: {},
        machineId: 'machine-1', executionTarget: { kind: 'session' }, workspaceTarget: { project: {
          machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo',
        } }, origin, resultDelivery: { kind: 'originating_session', originSessionId: sessionId },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'session', sessionId } },
      },
    }));
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: 'account-1', encryptionMode: 'plain',
      access: 'owner', dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
    const authenticatedReads: string[] = [];
    // The Machine belongs to another Account; the Session keeps its own admitted person.
    const requesterChannel = guestSession ? await createRequesterCurrentnessSocketHarness() : null;
    onTestFinished(async () => { await requesterChannel?.close(); });
    let requesterAtAdmission: string | null = null;
    const readRunRequester = () => acquireWorkflowRequesterCredentials({ happyHomeDir: configuration.happyHomeDir, serverId: 'profile',
      machineId: 'machine-1', installationId: identity.installationId, scopeId: runId, accountId: 'account-1',
      homeServerIdentityId: 'home', serverHttpBaseUrl: 'https://session-home.test' });
    http.request.mockImplementation(async (request: { url: string; method: string; headers: Record<string, string> }) => {
      expect(request).toMatchObject({
        url: `https://session-home.test${AUTOMATION_ACTION_INDEX_HTTP_PATH_V1}`,
        method: 'GET',
        headers: { Authorization: `Bearer ${credentials.token}` },
      });
      return { status: 200, data: { v: 1, rows: [] } };
    });
    const get = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string, options: { headers: Record<string, string> }) => {
      if (url.endsWith('/v2/account/session-follow-preferences')) {
        // Fresh Session-channel admission already opens the exact requester's
        // Account custody. A Run does not grant a restricted Session this read.
        expect(url).toBe('https://session-home.test/v2/account/session-follow-preferences');
        expect(options.headers.Authorization).toBe(`Bearer ${credentials.token}`);
        expect(options.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBeUndefined();
        return { status: 200, data: { ...DEFAULT_SESSION_AUTO_FOLLOW_PREFERENCES_V1,
          ...DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1, runReportPolicy: { preset: 'quiet' } } };
      }
      if (guestSession && url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (guestSession && url.includes('/v1/machines/machine-1/access')) return { status: 200, data: createMachineAccessReadFixture({
        machineId: 'machine-1', custodianAccountId: 'machine-owner', effectiveAccessClass: 'full' }) };
      if (guestSession && url.endsWith('/v1/account/entity-rows/prompt-library')) return { status: 200, data: { status: 'listed',
        rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
          content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) } };
      if (viaSession && url.includes('/v1/artifacts?')) return readEmptyPlainArtifactListFixture(url, 'account-1');
      if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200,
        data: { session: createSessionRecordFixture({ id: sessionId, share: null, encryptionMode: 'plain',
          metadata: JSON.stringify({ path: directory, machineId: 'machine-1', ...(missingBackend ? {} : { flavor: 'claude' }) }) }) } };
      if (url.endsWith('/v1/account/encryption/currentness')) {
        expect(url).toBe('https://session-home.test/v1/account/encryption/currentness');
        const authorization = context.externalActionExecutionAuthorization!;
        if (viaSession && !options.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]) return await get(url);
        if (options.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== authorization.token
          || !verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: 'workflow.run.start',
            target, installationId: identity.installationId, requestId: authorization.binding.requestId,
            method: 'GET', path: '/v1/account/encryption/currentness', publicKey: readInstallationMlDsa65PublicKey({ privateKey: identity.privateKeyBase64 }),
            signature: options.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ?? '',
          })) throw Object.assign(new Error('restricted_account_currentness'), { response: { status: 401, data: null } });
        expect(options.headers.Authorization).toBeUndefined();
      }
      return await get(url);
    });
    http.post.mockImplementation(async (url: string, body: Record<string, unknown>, options: { headers: Record<string, string> }) => {
      if (machineRouted && url.endsWith('/execution-authorization')) {
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        if (!request.envelope.target) throw new Error('Missing Workflow authorization target');
        currentAuthorization = { v: 1, token: 'home-execution-proof', binding: {
          ...context.externalActionExecutionAuthorization!.binding, target: request.envelope.target,
          accountEncryptionMode: 'plain', sessionActionOrigin: request.sessionActionOrigin,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        } };
        return { status: 200, data: context.externalActionExecutionAuthorization };
      }
      if (machineRouted && url.endsWith('/execution-authorization/verify')) {
        const authorization = context.externalActionExecutionAuthorization!;
        const path = new URL(url).pathname;
        expect(body).toEqual({ v: 1 });
        expect(options.headers.Authorization).toBeUndefined();
        expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token,
          effectActionId: 'workflow.run.start', target, installationId: identity.installationId,
          requestId: authorization.binding.requestId, method: 'POST', path, body,
          publicKey: readInstallationMlDsa65PublicKey({ privateKey: identity.privateKeyBase64 }),
          signature: options.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ?? '' })).toBe(true);
        return { status: 200, data: { ok: true } };
      }
      const headers = options.headers;
      const authorization = context.externalActionExecutionAuthorization!;
      const path = '/v3/automations/runs/workflow-storage';
      expect(url).toBe(`https://session-home.test${path}`);
      // Same admission boundary as registerWorkflowRunStorageRoutes: a
      // restricted Session token alone cannot read Account workflow storage.
      if (headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== authorization.token
        || body.publisherMachineId !== 'machine-1'
        || !headers[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]
        || !verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: 'workflow.run.start',
          target, installationId: identity.installationId, requestId: authorization.binding.requestId,
          method: 'POST', path, body, publicKey: readInstallationMlDsa65PublicKey({ privateKey: identity.privateKeyBase64 }),
          signature: headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ?? '',
        })) throw Object.assign(new Error('restricted_account_read'), { response: { status: 401, data: null } });
      expect(headers.Authorization).toBeUndefined();
      // Check the real Protocol proof at the HTTP boundary; the Server's
      // integration test independently owns persisted publisher admission.
      const { proof } = PluginInstallationManifestPublisherHeaderV1Schema.parse(JSON.parse(Buffer.from(
        headers[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]!, 'base64url').toString('utf8')));
      expect(proof).toMatchObject({ machineId: 'machine-1', installationId: identity.installationId, method: 'POST', path,
        bodySha256Base64Url: createHash('sha256').update(stringifyPluginInstallationManifestCanonicalJsonV1(body)).digest('base64url') });
      const { signatureBase64Url, ...unsigned } = proof;
      expect(verifyMachineInstallationStatement(createPluginInstallationManifestPublisherSigningInputV1({ proof: unsigned }),
        signatureBase64Url, readInstallationMlDsa65PublicKey({ privateKey: identity.privateKeyBase64 }))).toBe(true);
      authenticatedReads.push(String(body.operation));
      if (body.operation === 'run-key.census') return { data: keyCensus };
      if (freshWait && body.operation === 'get') {
        if (body.prepareAdmission) return { data: { run: null, keyCensus } };
        throw Object.assign(new Error('not found'), { response: { status: 404 } });
      }
      if (freshWait && body.operation === 'admit') {
        if (guestSession) {
          // The Machine can claim the Run as soon as Home admits it.
          const retained = await readRunRequester();
          requesterAtAdmission = retained?.credentials.token ?? null;
          await retained?.release();
        }
        // Read real producer bytes through the coordinator's stored reader,
        // then validate the accepted value against the canonical strict schema.
        const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
          envelope: parseWorkflowStoredContentEnvelopeV1(body.acceptedEnvelope) });
        expect(accepted).toMatchObject({ kind: 'available', content: { startedBy: 'agent', workDepth: 1,
          workspaceTarget: { project: { machineId: 'machine-1', directory } },
          materializedLeaves: [{ kind: 'wait', blockId: 'review' }],
          resultDelivery: { reportPolicy: { preset: 'quiet' } },
        } });
        if (accepted.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
        WorkflowAcceptedSnapshotV1Schema.parse(accepted.content);
        // The same authenticated Account as the direct CLI case is acting
        // inside a real admitted Agent Session here, not starting as a person.
        expect(credentials.token).toBe(workflowAccountPersonToken);
        expect(accepted.content.origin).not.toHaveProperty('authenticatedStarterV1');
        return { data: { kind: 'created', run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
          attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
          id: runId, origin, state: 'queued', revision: 0, machineId: 'machine-1', workflowCustodyState: 'pending',
          originDeliveryAckRevision: null,
          availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } } };
      }
      if (body.operation === 'get') return { data: { acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null, keyCensus,
        run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin, state: 'queued', revision: 0,
          attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
          machineId: 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
          availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      } };
      throw new Error(`unexpected_effect:${String(body.operation)}`);
    });
    const invocationHome = { serverId: 'profile', serverApiUrl: 'https://session-home.test' };
    if (viaSession) setActiveAccountSettingsSnapshot({ source: 'network', settings: AccountSettingsSchema.parse({}),
      rawSettings: {}, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      scopeKey: runWithServerHttpBaseUrl(invocationHome, () => resolveAccountSettingsScopeKey(credentials)),
      promptLibraryCatalog: { status: 'ready', rows: [{ revision: 1,
        record: PromptLibraryRecordV1Schema.parse({ key: 'role-overrides', value: { v: 1, overrides: {} } }) }],
        tombstones: [], diagnostics: [] },
    });
    const deps = runWithServerHttpBaseUrl(invocationHome, () => createCliActionDeps({ token: credentials.token, credentials,
      serverId: 'profile', serverIdentityId: 'home', serverHttpBaseUrl: 'https://session-home.test',
      sessionId: machineRouted ? 'cli-global' : sessionId,
      ...(machineRouted ? {} : { rawSession: { path: '/repo', machineId: 'machine-1' } }),
      ...(!machineRouted ? { getCurrentAppliedChildSelection: readAppliedChildSelection } : {}),
      getCurrentSessionBackendTarget: () => ({ kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }),
      resolveServerFeaturesSnapshot: () => enabledFeatures as never, mode: 'plain', ctx: null,
      ...(hasSigner ? { externalActionMachineRequestPrivateKey: identity.privateKeyBase64,
        externalActionMachineInstallationId: identity.installationId } : {}),
    }));
    const guest = guestSession ? await runWithServerHttpBaseUrl(invocationHome, () => prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials, homeServerIdentityId: 'home',
      attribution: { serverId: 'profile', accountId: 'account-1', machineId: 'machine-1', installationId: identity.installationId },
      preparedSessionId: sessionId, boundSessionId: sessionId,
      boundary: { serverId: 'profile', serverHttpBaseUrl: 'https://session-home.test', happyHomeDir: configuration.happyHomeDir },
      machineAdmission: { actorAccountId: 'account-1', custodianAccountId: 'machine-owner', role: 'use' },
      verifyMachineAdmissionCurrent: async () => true })) : null;
    if (guestSession && !guest) throw new Error('guest_session_bootstrap_required');
    onTestFinished(async () => { await guest?.admitted.dispose(); });
    const selectionRpcCount = () => sessionRpc.mock.calls.filter(([request]) =>
      request.method.endsWith(`:${SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1}`)).length;
    if (machineRouted) {
      await runWithServerHttpBaseUrl(invocationHome, () =>
        deps.resolveAgentStartContext!(context, { purpose: 'session_scope' }));
      expect(selectionRpcCount()).toBe(0);
    }
    const input = WorkflowActionInputSchemasV1['workflow.run.start'].parse({
      runId, source: { kind: 'inline', definition }, executionTarget: { kind: 'session' }, onComplete: { kind: 'originating_session' },
    });
    const result = await (async () => {
      if (!viaSession) return await deps.workflowAction!({ actionId: 'workflow.run.start', input, context });
      const command = 'node /runtime/.runner-snapshots/workflow-start/dist/index.mjs';
      const runner = { pid: process.pid, processStartTimeMs: 23_346,
        processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:workflow-start' };
      processIdentity.mockResolvedValue({ pid: process.pid, processStartTimeMs: runner.processStartTimeMs, command });
      const path = await createAgentRuntimeDaemonServiceAuthorityPath(configuration);
      const authority = { happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
        path, sessionId, runner,
        retainedAgent: createAgentSessionRunnerFactoryBinding({ v: 1, pluginId: 'acme.plugin', pluginVersion: '1.2.3',
          agentId: 'acme-agent', localAgentId: 'acme-agent', sourceCustody: { kind: 'managed',
            immutableGenerationId: `sha256:${'1'.repeat(64)}`, installSource: 'localPath' },
          locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
          normalizedModulePath: '/immutable/acme/runtime.mjs', loadMode: 'immutable-js' }) };
      const capability = 'A'.repeat(43);
      const daemon = createDaemonSessionAccountActionExecutor({ serverId: 'profile', serverHttpBaseUrl: 'https://session-home.test',
        token: credentials.token, credentials, machineId: 'machine-1',
        prepareExternalActionAuthorization: async ({ sessionActionOrigin, operation, workflowTarget, isCallerCurrent }) => {
          if (machineRouted) {
            // Mirror startup's canonical Machine fallback. Omitting workspace
            // wiring must reach the real Workflow owner, not a fixture refusal.
            target = workflowTarget ?? { kind: 'machine', machineId: 'machine-1' };
            const authorization = await prepareExternalActionRequesterAccountAuthorization({ actionId: operation.actionId,
              input: operation.input, requestId: operation.requestId, target, machineId: 'machine-1', sourceMachineId: 'machine-1',
              accountId: 'account-1', accountEncryptionMode: 'plain', tokenEpochHint: 0, token: credentials.token,
              serverId: 'profile', serverIdentityId: 'home', serverHttpBaseUrl: 'https://session-home.test',
              installationId: identity.installationId, privateKey: identity.privateKeyBase64, sessionActionOrigin, isCurrent: isCallerCurrent });
            return authorization ? { target, authorization } : null;
          }
          return { target, authorization: {
          ...context.externalActionExecutionAuthorization!, binding: {
            ...context.externalActionExecutionAuthorization!.binding, sessionActionOrigin,
          } } };
        },
        createExecutor: () => credentialedFactory ? createCliActionExecutorFromCredentials({
          credentials, serverId: 'profile', serverApiUrl: 'https://session-home.test', serverIdentityId: 'home',
          machineId: 'machine-1', pluginActionExecutionOwner: 'current_process',
          externalActionMachineRequestPrivateKey: identity.privateKeyBase64,
          externalActionMachineInstallationId: identity.installationId,
          resolveServerFeaturesSnapshot: () => enabledFeatures,
          ...(guest ? { requesterSessionBootstrap: guest.admitted } : {}),
        }) : createActionExecutor(deps),
      });
      type TransportBoundary = 'transport.header' | 'transport.request_parse' | 'transport.context'
        | 'transport.daemon_execute' | 'transport.response_parse';
      const transportErrors: Array<{ boundary: TransportBoundary;
        failureCause: ReturnType<typeof projectActionFailureCauseV1> }> = [];
      // The daemon client owns its Undici dispatcher. Exercise its real loopback
      // HTTP boundary rather than intercepting the unrelated global fetch.
      const control = Fastify();
      control.post(AGENT_RUNTIME_DAEMON_SERVICES_PATH, async incoming => {
        let boundary: TransportBoundary = 'transport.header';
        try {
          expect(incoming.headers['x-happier-daemon-token']).toBe(capability);
          boundary = 'transport.request_parse';
          const request = AgentRuntimeDaemonServiceRequestV1Schema.parse(incoming.body);
          boundary = 'transport.context';
          expect(request.context).toEqual({ token: capability, sessionId });
          if (request.operation.kind !== 'action.execute') throw new Error('unexpected daemon operation');
          const operation = request.operation;
          // Startup's withSessionAccountHome scopes the entire daemon call,
          // including the global executor's later caller metadata lookup.
          boundary = 'transport.daemon_execute';
          const outcome = await runWithServerHttpBaseUrl(invocationHome, () => daemon(operation,
            { sessionId: request.context.sessionId, isCurrent: async () => true }));
          boundary = 'transport.response_parse';
          return AgentRuntimeDaemonServiceResponseV1Schema.parse({ ok: true,
            result: { kind: 'action.execution', requestId: operation.requestId, outcome } });
        } catch (error) {
          transportErrors.push({ boundary, failureCause: projectActionFailureCauseV1(error, boundary) });
          throw error;
        }
      });
      await control.listen({ host: '127.0.0.1', port: 0 });
      onTestFinished(() => control.close());
      const address = control.server.address();
      if (!address || typeof address === 'string') throw new Error('missing_daemon_control_address');
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: address.port, capability });
      vi.stubEnv('HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE', path);
      try {
        const session = createSessionAccountActionExecutor({
          base: createActionExecutor(createCliActionDeps({ token: '', sessionId, mode: 'plain', ctx: null })),
          client: { sessionId, getServerBinding: () => ({ serverId: 'profile', serverUrl: 'https://session-home.test' }),
            rpcHandlerManager: { invokeLocal: async () => null, registerHandler() {} }, updateMetadata() {},
            getActiveTurnAdmissionWitness: () => ({ turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 1, userMessageSeqs: [1],
              agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: nullCallerPermission ? null : 'default',
              causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } }),
          },
        });
        const response = await session.execute('workflow.run.start', input, { surface: 'agent', actionRequestId: 'request-1' });
        expect(transportErrors, JSON.stringify(transportErrors)).toEqual([]);
        if (miswiredSelection) {
          expect(response).toMatchObject({ ok: false, errorCode: 'target_unavailable',
            details: { reason: 'engine_unavailable' } });
          expect(authenticatedReads).not.toContain('admit');
          return response;
        }
        if (missingBackend) {
          expect(WorkflowActionFailureV1Schema.parse(response)).toMatchObject({ ok: false, errorCode: 'target_unavailable',
            details: { code: 'target_unavailable', reason: 'caller_agent_unavailable' } });
          expect(diagnostic.mock.calls).toContainEqual([expect.any(String), expect.objectContaining({
            reason: 'action_executor_refused', requestId: 'request-1', errorCode: 'target_unavailable',
            refusalReason: 'caller_agent_unavailable',
          })]);
          expect(sessionRpc).not.toHaveBeenCalled();
          expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/home-execution-proof|Bearer|\/repo/);
          expect(authenticatedReads).not.toContain('admit');
          return response;
        }
        if (unavailableWorkspace) {
          expect(WorkflowActionFailureV1Schema.parse(response)).toMatchObject({ ok: false, errorCode: 'target_unavailable',
            details: { reason: 'workspace_unavailable' } });
          expect(diagnostic.mock.calls).toContainEqual([expect.any(String), expect.objectContaining({
            reason: 'action_executor_refused', errorCode: 'target_unavailable', refusalCode: 'target_unavailable',
            refusalPhase: 'workflow_workspace', refusalReason: 'workspace_unavailable',
            elapsedSubphasesMs: expect.objectContaining({ workflow_workspace: expect.any(Number),
              workflow_materialization_context: expect.any(Number) }),
          })]);
          expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/home-execution-proof|missing-workflow-start-diag-workspace/);
          expect(authenticatedReads).not.toContain('admit');
          return response;
        }
        expect(response).toEqual({ ok: true, result: expect.objectContaining({ admission: freshWait ? 'created' : 'existing' }) });
        if (machineRouted) expect(selectionRpcCount()).toBe(1);
        if (!response.ok) return response;
        return WorkflowActionOutputSchemasV1['workflow.run.start'].parse(response.result);
      } finally {
        await removeAgentRuntimeDaemonServiceAuthorityIfOwned({ ...authority, capabilityDigest: hashPrivateBearer(capability) });
      }
    })();
    if (unavailableWorkspace || missingBackend || miswiredSelection) return;
    if (!hasSigner) {
      // Signed Account currentness is unavailable before storage without its
      // signer; the encryption owner projects that as unavailable content.
      expect(result).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
      expect(http.post).not.toHaveBeenCalled();
      return;
    }
    expect(result).toMatchObject({ admission: freshWait ? 'created' : 'existing', run: { id: runId, state: 'queued' } });
    if (nullCallerPermission) expect(context.externalActionExecutionAuthorization!.binding.sessionActionOrigin?.callerPermissionMode).toBeNull();
    if (machineRouted) expect(context.externalActionExecutionAuthorization!.binding.target).toEqual({
      kind: 'machine', machineId: 'machine-1', project: { machineId: 'machine-1', directory },
    });
    if (guestSession) expect(requesterAtAdmission).toBe(credentials.token);
    expect(authenticatedReads).toContain('get');
  });

  it.each(['detached_run', 'unassigned', 'session', 'declined'] as const)('offers %s recovery from the exact current native turn and capability, never a recorded recovery choice', async (recovered) => {
    const targetKind = recovered === 'unassigned' ? 'detached_run' : recovered === 'declined' ? 'session' : recovered;
    const runId = '11111111-1111-4111-8111-111111111111';
    const recordId = '33333333-3333-4333-8333-333333333333';
    const rootId = '44444444-4444-4444-8444-444444444444';
    const timestamp = '2026-01-01T00:00:00.000Z';
    const sessionId = 'c' + 'a'.repeat(24);
    const run = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null, id: runId, origin: { kind: 'direct' }, state: 'interrupted', revision: 2,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      machineId: recovered === 'unassigned' ? null : 'machine-1', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false,
         restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [] },
      createdAt: timestamp, updatedAt: timestamp };
    const definition = validateWorkflowDefinition({ version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }, blocks: ['work'] }).normalizedDefinition!;
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: { definition, authoredDefinition: definition, startedBy: 'user', workDepth: 0, metadata: null, frozenChildren: {},
        materializedLeaves: [{ sourceKey: '$root', blockId: definition.blocks[0]!.id, kind: 'step',
          selection: definition.defaults ?? {}, authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: targetKind } }],
        source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1',
        executionTarget: { kind: targetKind }, workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } },
    }));
    let index = { id: recordId, runId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0', contentRevision: '0',
      lifecycle: recovered === 'declined' ? 'waiting_for_approval' : 'failed', createdAt: timestamp, updatedAt: timestamp };
    let contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId,
        sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: definition.blocks[0]!.id, scope: [] },
        attempt: '0', logicalInvocationRecordId: recordId,
        workspace: { descriptor: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
        execution: recovered === 'declined' ? { kind: 'action', actionId: 'session.message.send', actionRequestId: 'question-1', localInputId: 'input-1',
          input: { sessionId, message: 'Work' }, output: { kind: 'approval_request_created', artifactId: 'question', actionId: 'session.message.send' } }
          : targetKind === 'detached_run' ? { kind: 'detached_run', runId: 'native-run', localInputId: 'input-1', runtimeSelection: {} }
          : { kind: 'session', sessionId, localInputId: 'input-1' },
        recovery: { conversation: 'same_conversation', input: { kind: 'original' } } },
    }));
    let rootIndex = { ...index, id: rootId, sequence: '0', parentRecordId: null, lifecycle: 'needs_attention' };
    let rootContentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
        attempt: '0', logicalInvocationRecordId: rootId },
    }));
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: 'account-1', runId },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId,
        nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } },
    }));
    let checkpointAvailable = true;
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      runId, ownerAccountId: 'account-1', encryptionMode: 'plain', access: 'owner',
      dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
    http.post.mockImplementation(async (url: string, body: Readonly<Record<string, unknown>>) => {
      if (url.endsWith(`/v1/actions/${SESSION_CONTINUATION_INSPECT_ACTION_ID_V1}`)) {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse('envelope' in body ? body.envelope : body);
        expect(envelope.target).toEqual({ kind: 'machine', machineId: 'machine-1' });
        expect(envelope.input).toEqual({ sessionId, selection: { v: 1, agentId: 'codex' } });
        return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({
          v: 1, actionId: SESSION_CONTINUATION_INSPECT_ACTION_ID_V1, requestId: envelope.requestId,
          execution: { ok: true, result: { status: 'answered',
            inspection: { type: 'available', protocolVersion: 1, sameSessionTransition: false } } },
        }) };
      }
      if (body.operation === 'get') return { data: { run, acceptedEnvelope,
        checkpointEnvelope: checkpointAvailable ? checkpointEnvelope : null, resultEnvelope: null, keyCensus } };
      if (body.operation === 'run-key.census') return { data: keyCensus };
      if (body.operation === 'invocations.get') return { data: { invocation: body.invocationId === recordId
        ? { index, contentEnvelope, parentRevision: 2 }
        : body.invocationId === rootId
          ? { index: rootIndex, contentEnvelope: rootContentEnvelope, parentRevision: 2 } : null } };
      if (recovered === 'declined' && body.operation === 'invocations.fact' && typeof body.contentEnvelope === 'string') {
        const isRoot = body.invocationId === rootId;
        if (!isRoot && body.invocationId !== recordId) throw new Error('unexpected_invocation');
        const prior = isRoot ? rootIndex : index;
        if (body.invocationAttempt !== prior.attempt || body.expectedLifecycle !== prior.lifecycle
          || body.expectedContentRevision !== prior.contentRevision) throw new Error('currentness_conflict');
        const updated = WorkflowRunInvocationIndexV1Schema.parse({ ...prior, lifecycle: body.lifecycle,
          contentRevision: (BigInt(prior.contentRevision) + 1n).toString() });
        if (isRoot) {
          rootIndex = { ...updated, parentRecordId: null };
          rootContentEnvelope = body.contentEnvelope;
        } else {
          index = { ...updated, parentRecordId: rootId };
          contentEnvelope = body.contentEnvelope;
        }
        return { data: { ...updated, parentRevision: 2 } };
      }
      if (body.operation === 'invocations.list') return { data: {
        invocations: [rootIndex, index].filter(row => body.parentRecordId === undefined || row.parentRecordId === body.parentRecordId),
        parentRevision: 2, keyCensus,
        ...(body.progressEnvelopes ? { progressEnvelopesByInvocationId: { [rootId]: rootContentEnvelope, [recordId]: contentEnvelope } } : {}) } };
      throw new Error(`unexpected_effect:${String(body.operation)}`);
    });
    let replyCustodyUnavailable = false;
    if (targetKind === 'session') {
      const baseGet = http.get.getMockImplementation()!;
      const input = { id: 'input-row', seq: 7, localId: 'input-1', createdAt: 1, updatedAt: 1,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } } };
      http.get.mockImplementation(async (url: string) => {
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (url.endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: {
          id: 'machine-1', kind: 'persistent', accessClass: 'full', active: true, revokedAt: null, replacedByMachineId: null,
          metadata: JSON.stringify({ machineId: 'machine-1' }), metadataVersion: 1,
          daemonState: '{}', daemonStateVersion: 1,
          access: { custodian: { accountId: 'account-1', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
        } } };
        if (url.endsWith(`/v1/sessions/${sessionId}/turns`)) return { status: 200,
          data: SessionTurnsProjectionV1Schema.parse({ v: 1, sessionId, updatedAt: 2, latestTurnId: 'turn-1', turns: [{
            turnId: 'turn-1', agentId: 'codex', status: 'completed', startedAt: 1, updatedAt: 2, terminalAt: 2,
            transcriptAnchors: { startUserMessageSeq: 7, userMessageSeqs: [7], startSeqInclusive: 7,
              endSeqInclusive: 9, finalAssistantMessageSeq: null },
          }] }),
        };
        if (new URL(url, 'http://home.test').pathname.endsWith('/reply')) return { status: 200, data: { v: 1, status: replyCustodyUnavailable ? 'unavailable' : 'none' } };
        if (url.includes('/messages/by-local-id/')) return { status: 200, data: { message: input } };
        if (url.includes('/messages?')) return { status: 200, data: { hasMore: false, messages: [input,
          { id: 'started', seq: 8, localId: null, createdAt: 2, content: { t: 'plain', v: { role: 'agent',
            content: { type: 'acp', data: { type: 'task_started', id: 'turn-1' } } } } },
          { id: 'settled', seq: 9, localId: null, createdAt: 2, content: { t: 'plain', v: { role: 'agent',
            content: { type: 'acp', data: { type: 'task_complete', id: 'turn-1' } } } } },
        ] } };
        if (url.endsWith('/pending')) return { status: 200, data: { pending: [] } };
        if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
          id: sessionId, active: true, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine-1', path: '/repo', flavor: 'codex' }),
        }) } };
        return await baseGet(url);
      });
    }
    machineRpc.mockImplementation(async (input) => {
      if (input.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1,
        projection: { v: 2, generation: 1, agentsById: { codex: { id: 'codex',
          capabilities: { sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } } } }, familiesById: {} } };
      return { run: { runId: 'native-run', callId: 'call', sidechainId: 'sidechain', intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default', retentionPolicy: 'resumable',
      runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
      inputTurns: { occurrenceId: 'occurrence', current: { turnId: 'turn', inputIds: ['input-1'], state: 'failed' } },
      interaction: { kind: 'retained_agent_session.v1', capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
      lifecycle: { v: 1, state: 'current' } } };
    });
    const credentials = { token: workflowAccountPersonToken, encryption: null };
    // The Machine reads the stored question, which holds more than a public read shows.
    const declined = ApprovalRequestV2Schema.parse({ v: 2, status: 'rejected', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'agent' },
      requestedSurface: 'agent', summary: 'Send a message', actionId: 'session.message.send', actionArgs: { sessionId, message: 'Work' },
      approval: { flow: 'deferred', result: 'optional' }, decision: { kind: 'reject', decidedAtMs: 2, authority: 'present_user' },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'home', serverIdentityId: 'srv_home',
        accountId: 'account-1', machineId: 'machine-1', sessionId, actionId: 'session.message.send', requestId: 'question-1',
        workflowInvocationRecordId: recordId,
        caller: { kind: 'workflowRun', runId, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } } });
    const deps = createCliActionDeps({ token: credentials.token, credentials,
      ...(recovered === 'declined' ? { decisionApprovalStore: { ...createCliApprovalsArtifactStore({ credentials }), approvalsGet: async () => declined } } : {}),
      sessionId: 'cli-global', mode: 'plain', ctx: null, resolveServerFeaturesSnapshot: () => enabledFeatures as never });
    const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    if (recovered === 'unassigned') {
      // This CLI is installed on a different computer. That computer can't observe this Run.
      vi.spyOn(machineRegistration, 'readActiveMachineId').mockResolvedValue('cli-machine');
    }
    const inspected = await deps.workflowAction!({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: recordId }, context });
    if (recovered === 'unassigned') {
      expect(inspected).toMatchObject({ invocation: { recoveryAvailability: {
        reattach: { kind: 'unavailable' }, continueSameConversation: { kind: 'unavailable' },
      } } });
      expect(machineRpc).not.toHaveBeenCalled();
      return;
    }
    if (recovered === 'declined') {
      expect(inspected).toMatchObject({ invocation: { index: { lifecycle: 'waiting_for_approval' }, recoveryAvailability: {
        reattach: { kind: 'available' } } } });
      expect(await deps.workflowAction!({ actionId: 'workflow.run.resume', input: { mode: 'recover', runId, expectedRevision: 2,
        invocations: [{ kind: 'reattach', invocation: { recordId } }] }, context: {} }))
        .toMatchObject({ run: { id: runId, state: 'interrupted', revision: 2 }, intent: 'recovery_required' });
      expect(await deps.workflowAction!({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: recordId }, context: {} }))
        .toMatchObject({ invocation: { index: { id: recordId, attempt: '0', lifecycle: 'failed' },
          progress: { reason: { code: 'approval_rejected' } },
          recoveryAvailability: { retry: { kind: 'available', causalInvocationIds: expect.arrayContaining([recordId]) } } } });
      expect(http.post.mock.calls.some(([, body]) => ['invocations.admit', 'invocations.recover', 'initialize'].includes(body.operation))).toBe(false);
      expect(sessionRpc).not.toHaveBeenCalled();
      expect(signedRootAction).not.toHaveBeenCalled();
      return;
    }
    expect(inspected, JSON.stringify({ inspected, reads: http.get.mock.calls.map(([url]) => url) }))
      .toMatchObject({ invocation: { recoveryAvailability: { retry: { kind: 'available' }, continueSameConversation: { kind: 'available' } } } });
    if (targetKind === 'session') {
      // An unreadable original obligation cannot borrow the later transcript's completion.
      replyCustodyUnavailable = true;
      expect(await deps.workflowAction!({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: recordId }, context }))
        .toMatchObject({ invocation: { recoveryAvailability: { retry: { kind: 'unavailable' }, continueSameConversation: { kind: 'unavailable' } } } });
      replyCustodyUnavailable = false;
    }
    expect(machineRpc.mock.calls.every(([input]) => input.machineId === 'machine-1')).toBe(true);
    expect(await deps.workflowAction!({ actionId: 'workflow.run.invocations.list', input: { runId }, context: {} }))
      .toEqual({ invocations: [rootIndex, index], parentRevision: 2 });
    if (targetKind === 'detached_run') {
      index.lifecycle = 'running';
      machineRpc.mockResolvedValue({ run: { runId: 'native-run', callId: 'call', sidechainId: 'sidechain', intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
        inputTurns: { occurrenceId: 'occurrence', current: { turnId: 'turn', inputIds: ['input-1'], state: 'active' } } } });
      const nativeReadsBefore = machineRpc.mock.calls.length;
      expect(await deps.workflowAction!({ actionId: 'workflow.run.resume', input: { mode: 'recover', runId, expectedRevision: 2,
        invocations: [{ kind: 'reattach', invocation: { recordId } }] }, context: {} }))
        .toMatchObject({ run: { id: runId, state: 'interrupted', revision: 2 }, intent: 'recovery_required' });
      expect([...new Set(machineRpc.mock.calls.slice(nativeReadsBefore).map(([input]) => input.method))])
        .toEqual([SESSION_RPC_METHODS.EXECUTION_RUN_GET]);
      expect(http.post.mock.calls.some(([, body]) => ['invocations.admit', 'invocations.recover', 'invocations.fact', 'initialize'].includes(body.operation))).toBe(false);
      const activeNative = ExecutionRunGetResponseSchema.parse(await machineRpc.mock.results.at(-1)?.value);
      machineRpc.mockResolvedValueOnce(activeNative).mockResolvedValueOnce({ ...activeNative, run: { ...activeNative.run,
        inputTurns: { occurrenceId: 'occurrence', current: { turnId: 'turn', inputIds: ['input-1'], state: 'completed',
          result: { kind: 'text', value: 'Done' } } },
      } });
      // Separate negative: without a checkpoint, reconciliation has no authoritative structural root. A settled native result
      // must not claim reconciliation when the frozen lexical binding is absent.
      checkpointAvailable = false;
      await expect(deps.workflowAction!({ actionId: 'workflow.run.resume', input: { mode: 'recover', runId, expectedRevision: 2,
        invocations: [{ kind: 'reattach', invocation: { recordId } }] }, context: {} }))
        .resolves.toMatchObject({ ok: false, errorCode: 'workflow_outcome_unresolved' });
    }
  });

  it.each(['plain', 'e2ee'] as const)('reads a shared %s Workflow as a Plain CLI requester', async mode => {
    const definition = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'check',
      document: { text: 'Review the draft', references: [], attachments: [] } }] };
    const artifactRead = http.get.getMockImplementation();
    http.get.mockImplementation(async (url: string, ...args: unknown[]) => {
      if (!url.endsWith('/v1/artifacts/definition-1')) return artifactRead!(url, ...args);
      if (mode === 'e2ee') return { status: 409, data: { error: 'recipient_key_unavailable', reason: 'plain_account' } };
      return { status: 200, data: { id: 'definition-1', ownerAccountId: 'other-account', access: 'view', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId: 'definition-1',
          revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Review' } }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    const deps = createCliActionDeps({ token: workflowAccountPersonToken, credentials: { token: workflowAccountPersonToken, encryption: null },
      resolveServerFeaturesSnapshot: () => enabledFeatures, sessionId: 'cli-global', mode: 'plain', ctx: null });
    const result = await deps.workflowAction!({ actionId: 'workflow.definition.get', input: { definitionId: 'definition-1' },
      context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } });
    if (mode === 'e2ee') {
      expect(result).toMatchObject({ ok: false, errorCode: 'recipient_key_unavailable', details: { reason: 'plain_account' } });
    } else {
      expect(result).toMatchObject({ definition, metadata: { title: 'Review' } });
    }
  });

  it('shares an opened plain Workflow through the credentialed Action host with a key-free storage write', async () => {
    const grants = { artifactId: 'definition-1', ownerAccountId: 'account-1', access: 'owner', grants: [], changed: true };
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/v1/artifacts/definition-1')) return { status: 200, data: {
        id: 'definition-1', ownerAccountId: 'account-1', access: 'owner', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId: 'definition-1', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Shared' } }),
        body: encodePlainArtifactStoredContent({ body: '{}' }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      } };
      if (url.endsWith('/access/recipients')) return { status: 200, data: {
        artifactId: 'definition-1', ownerAccountId: 'account-1', access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
      } };
      throw new Error(`unexpected_get:${url}`);
    });
    http.put.mockResolvedValue({ status: 200, data: grants });
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null }, sessionId: 'session-1', mode: 'plain', ctx: null });
    const input = { artifactId: 'definition-1', principal: { kind: 'team', teamId: 'team-1' }, accessLevel: 'edit' };
    await expect(createActionExecutor(deps).execute('artifact.access.grants.set' as ActionId, input, {
      surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, bypassApprovals: true,
    })).resolves.toEqual({
      ok: true, result: grants,
      automationNotices: [{ code: 'action_automations_not_checked', reason: 'matching_unavailable' }],
    });
    expect(http.put).toHaveBeenCalledWith(expect.stringContaining('/v1/artifacts/definition-1/access/grants'), input, expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer token' }) }));
    expect(http.post).not.toHaveBeenCalled();
  });

  it('normalizes a prompt-only Workflow from the trusted calling Session context', async () => {
    const deps = createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null }, sessionId: 'session-1',
      rawSession: { path: process.cwd(), machineId: 'machine-1' },
      getCurrentSessionBackendTarget: () => ({ kind: 'backend', backendId: 'codex', sourceKind: 'built_in' }),
      resolveServerFeaturesSnapshot: () => enabledFeatures as never,
      mode: 'plain', ctx: null,
    });
    const result = await deps.workflowAction!({
      actionId: 'workflow.validate',
      input: { definition: { blocks: ['work'] } },
      context: { defaultSessionId: 'session-1' },
    });

    expect(result).toMatchObject({
      valid: true,
      normalizedDefinition: {
        defaults: {
          agentTarget: {
            kind: 'agent',
            identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
          },
        },
      },
    });
    // Caller authorization may read currentness and the authenticated Session
    // index; normalization never fetches saved Workflow content or starts work.
    expect(http.get.mock.calls.every(([url]) => typeof url === 'string'
      && url.endsWith('/v1/account/encryption/currentness'))).toBe(true);
    expect(http.post.mock.calls.every(([url, input]) => typeof url === 'string'
      && url.endsWith('/v2/sessions/lookup-by-tags')
      && JSON.stringify(input) === JSON.stringify({ tags: ['session-1'] }))).toBe(true);
    expect(http.put).not.toHaveBeenCalled();
    expect(http.delete).not.toHaveBeenCalled();
  });

  it.each(['workflow.run.invocations.list', 'workflow.run.cancel'] as const)(
    'keeps an unqualified Account %s independent of its daemon relay while enforcing explicit restrictions', async actionId => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const run = WorkflowRunSummaryV1Schema.parse({ sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: runId, origin: { kind: 'direct' }, state: 'cancelled', revision: 1,
      machineId: 'machine-remote', workflowCustodyState: 'settled', originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false,
        inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
    });
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: 'account-1', encryptionMode: 'plain',
      access: 'owner', dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], visibleTeamId: null,
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
    let accessible = true;
    const operations: string[] = [];
    // Only Home HTTP is substituted. Keep private root ingress, target resolution,
    // Action execution, Workflow policy and storage serialization composed.
    http.post.mockImplementation(async (_url: string, body: Record<string, unknown>) => {
      operations.push(String(body.operation));
      if (!accessible) throw Object.assign(new Error('forbidden'), { response: { status: 403 } });
      if (body.operation === 'get') return { data: { run, acceptedEnvelope: 'opaque', checkpointEnvelope: null,
        resultEnvelope: null, keyCensus } };
      if (body.operation === 'invocations.list') return { data: { invocations: [], parentRevision: 1 } };
      if (body.operation === 'cancel') return { data: { run, intent: 'cancelled' } };
      throw new Error('unexpected_workflow_storage_operation');
    });
    const credentials = { token: workflowAccountPersonToken, encryption: null };
    const identity = createMachineInstallationIdentityFixture();
    const privateKey = Buffer.from(identity.privateKeyBase64, 'base64url');
    vi.spyOn(installation, 'readCurrentMachineInstallation').mockResolvedValue({ machineId: 'machine-relay', identity: {
      version: 1, installationId: identity.installationId, createdAt: 0,
      publicKey: Buffer.from(identity.privateKeyBase64, 'base64url').subarray(32).toString('base64url'), privateKey: identity.privateKeyBase64,
    } });
    const resolveTarget = createDaemonExternalActionTargetResolver({ credentials });
    const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
      serverId: 'server-local', serverIdentityId: 'srv_workflow_home', serverHttpBaseUrl: 'https://workflow-home.test',
      externalActionMachineRequestPrivateKey: privateKey, externalActionMachineInstallationId: identity.installationId,
      sessionId: 'cli-global', mode: 'plain', ctx: null, resolveServerFeaturesSnapshot: () => enabledFeatures }));
    const app = createDaemonControlApp({ getChildren: () => [], machineId: 'machine-relay',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'private-control-token',
      externalActionApi: { receivingCustody: testAccountActionCustody, currentServerId: 'server-local', currentAccountId: 'account-1', verifyPat: vi.fn(),
        resolveTarget, executor,
      } });
    const invoke = (restricted = false) => app.inject({ method: 'POST', url: '/actions/root/execute',
      headers: { 'x-happier-daemon-token': 'private-control-token' },
      payload: { actionId, input: { runId, ...(actionId === 'workflow.run.cancel' ? { expectedRevision: 0 } : {}) },
        ...(restricted ? { target: { kind: 'machine', machineId: 'machine-relay' } } : {}) } });
    try {
      const expected = actionId === 'workflow.run.cancel' ? { run: { id: runId, machineId: 'machine-remote' }, intent: 'cancelled' }
        : { invocations: [], parentRevision: 1 };
      const result = (await invoke()).json();
      expect(result, JSON.stringify({ result, operations })).toMatchObject({ ok: true, result: expected });
      expect(operations).toEqual([actionId === 'workflow.run.cancel' ? 'cancel' : 'invocations.list']);
      operations.length = 0;
      expect((await invoke(true)).json()).toMatchObject({ ok: false, errorCode: 'target_unavailable',
        details: { reason: 'target_binding_mismatch' } });
      expect(operations).toEqual(['get']);
      operations.length = 0;
      const envelope = { v: 1 as const, input: { runId, ...(actionId === 'workflow.run.cancel' ? { expectedRevision: 0 } : {}) } };
      const authentication = { kind: 'account' as const, tokenEpoch: 0 };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-workflow-scope', binding: {
        accountId: 'account-1', authentication, custodianAccountId: 'account-1', accountEncryptionMode: 'plain',
        serverIdentityId: 'srv_workflow_home', machineId: 'machine-relay', installationId: identity.installationId,
        actionId, requestId: 'signed-workflow-request', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        target: { kind: 'machine', machineId: 'machine-relay' },
      } });
      // Home verification is the network boundary; exact signed target scope,
      // installed request signing and the Workflow owner remain real.
      expect(await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope,
        principal: { accountId: 'account-1', authority: 'present_user', authentication },
        currentMachineId: 'machine-relay', currentAccountId: 'account-1', currentServerId: 'server-local',
        currentInstallationId: identity.installationId, executionAuthorization: authorization,
        externalActionMachineRequestPrivateKey: privateKey, verifyExecutionAuthorization: async () => true,
        resolveTarget, executor,
      })).toMatchObject({ kind: 'response', response: { execution: { ok: false, errorCode: 'target_unavailable',
        details: { reason: 'target_binding_mismatch' } } } });
      expect(operations).toEqual(['get']);
      operations.length = 0;
      accessible = false;
      expect((await invoke()).json()).toMatchObject({ ok: false, errorCode: 'run_access_denied' });
      expect(operations).toEqual([actionId === 'workflow.run.cancel' ? 'cancel' : 'invocations.list']);
    } finally { await app.close(); }
  });

  it('keeps malformed unqualified Account input at canonical Action validation', async () => {
    const credentials = { token: workflowAccountPersonToken, encryption: null };
    await expect(executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: 'skills.read', envelope: { v: 1, input: {} },
      principal: { authority: 'present_user' }, currentMachineId: 'machine-relay',
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
      executor: createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
        sessionId: 'cli-global', mode: 'plain', ctx: null })),
    })).resolves.toMatchObject({ kind: 'response', response: { execution: { ok: false, errorCode: 'invalid_parameters' } } });
    expect(http.post).not.toHaveBeenCalled();
  });

  it('records Account cancellation without resolving a local execution machine', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    http.post.mockResolvedValue({ data: { run: { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: runId, origin: { kind: 'direct' }, state: 'cancelled', revision: 1,
      machineId: 'offline-machine', workflowCustodyState: 'settled', originDeliveryAckRevision: null,
      availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false,
        inspectExecution: false, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
    }, intent: 'cancelled' } });
    const deps = createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null },
      resolveServerFeaturesSnapshot: () => enabledFeatures as never,
      sessionId: 'cli-global',
      mode: 'plain', ctx: null,
    });
    await expect(deps.workflowAction!({
      actionId: 'workflow.run.cancel', input: { runId, expectedRevision: 0 }, context: { surface: 'cli' },
    })).resolves.toMatchObject({ run: { id: runId, state: 'cancelled' }, intent: 'cancelled' });
    expect(http.post.mock.calls[0]?.[1]).toEqual({ operation: 'cancel', runId, expectedRevision: 0 });
    expect(http.get).not.toHaveBeenCalled();
  });

  it.each(['absent', 'transport_failed'] as const)('distinguishes an absent Workflow validation target from a failed inventory read (%s)', async observation => {
    http.get.mockImplementation(async (url: string) => {
      expect(url).toContain('/v1/machines');
      if (observation === 'absent') return { status: 200, data: [] };
      throw Object.assign(new Error('inventory transport failed'), { response: { status: 503 } });
    });
    const deps = createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null }, sessionId: 'cli-global',
      resolveServerFeaturesSnapshot: () => enabledFeatures as never,
      mode: 'plain', ctx: null,
    });
    const result = await deps.workflowAction!({
      actionId: 'workflow.validate',
      input: { definition: { version: 1, blocks: [{ kind: 'wait', id: 'review',
        document: { text: 'Review', references: [], attachments: [] } }] },
        target: { machineId: 'missing-machine' } },
      context: { surface: 'cli' },
    });
    expect(result).toMatchObject(observation === 'absent'
      ? { valid: false, issues: [expect.objectContaining({ code: 'target_unavailable' })] }
      : { ok: false, errorCode: 'storage_unavailable', failureCause: { httpStatus: 503 } });
  });

  it('does not fabricate Session ingress defaults for a non-Session caller', async () => {
    const deps = createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null }, sessionId: 'session-1',
      rawSession: { path: process.cwd(), machineId: 'machine-1' },
      getCurrentSessionBackendTarget: () => ({ kind: 'backend', backendId: 'codex', sourceKind: 'built_in' }),
      resolveServerFeaturesSnapshot: () => enabledFeatures as never,
      mode: 'plain', ctx: null,
    });

    await expect(deps.workflowAction!({
      actionId: 'workflow.validate',
      input: { definition: { blocks: ['work'] } },
      context: { surface: 'cli' },
    })).resolves.toMatchObject({ valid: false });
    expect(http.get).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });

  it('defaults Session Workflow ingress to the admitted external Agent, never the metadata flavor', async () => {
    const external = { kind: 'agent' as const, identity: { pluginId: 'acme.sample', localId: 'sample' } };
    const deps = createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null }, sessionId: 'session-1',
      rawSession: { path: process.cwd(), machineId: 'machine-1' },
      getCurrentSessionMetadata: () => ({ path: process.cwd(), machineId: 'machine-1', flavor: 'codex' }),
      getCurrentSessionBackendTarget: () => external,
      resolveServerFeaturesSnapshot: () => enabledFeatures as never,
      mode: 'plain', ctx: null,
    });

    await expect(deps.workflowAction!({
      actionId: 'workflow.validate',
      input: { definition: { blocks: ['work'] } },
      context: { surface: 'agent', defaultSessionId: 'session-1' },
    })).resolves.toMatchObject({ valid: true, normalizedDefinition: { defaults: { agentTarget: external } } });
    // A selector for a different Session never borrows the bound admitted identity.
    await expect(deps.workflowAction!({
      actionId: 'workflow.validate',
      input: { definition: { blocks: ['work'] } },
      context: { surface: 'agent', defaultSessionId: 'session-2' },
    })).resolves.not.toMatchObject({ normalizedDefinition: { defaults: { agentTarget: external } } });
  });

  it('validates Workflow shorthand from a configured ACP Session with the exact definition', async () => {
    const identity = { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' };
    const backendTarget = { kind: 'agent' as const, identity, definitionId: 'qa-configured-acp' };
    const deps = createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null }, sessionId: 'session-1',
      getCurrentSessionMetadata: () => ({ path: process.cwd(), machineId: 'machine-1', flavor: 'custom-acp' }),
      getCurrentSessionBackendTarget: () => backendTarget,
      resolveServerFeaturesSnapshot: () => enabledFeatures as never,
      mode: 'plain', ctx: null,
    });

    await expect(deps.workflowAction!({
      actionId: 'workflow.validate',
      input: { definition: { blocks: ['work'] } },
      context: { surface: 'agent', defaultSessionId: 'session-1', actionCaller: {
        kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0,
      } },
    })).resolves.toMatchObject({ valid: true, normalizedDefinition: { defaults: { agentTarget: backendTarget } } });
  });

  it('reports transport unavailable without promoting a session caller to signed-root authority', async () => {
    const deps = createCliActionDeps({
      token: 'token',
      sessionId: 'session-1',
      rawSession: { path: process.cwd(), machineId: 'machine-1' },
      getCurrentSessionMetadata: () => ({ path: process.cwd(), machineId: 'machine-1' }),
      getCurrentSessionBackendTarget: () => ({ kind: 'backend', backendId: 'codex', sourceKind: 'built_in' }),
      mode: 'plain',
      ctx: null,
    });
    const execute = deps.workflowAction;
    expect(execute).toBeDefined();
    if (!execute) throw new Error('expected Workflow Action boundary');

    await expect(execute({
      actionId: 'workflow.run.get',
      input: { runId: '33333333-3333-4333-8333-333333333333' },
      context: { surface: 'agent', defaultSessionId: 'session-1' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'target_unavailable',
      error: 'target_unavailable',
    });
    const executor = createActionExecutor({ ...deps });
    await expect(executor.execute('workflow.run.get', {
      runId: '33333333-3333-4333-8333-333333333333',
    }, {
      surface: 'agent', defaultSessionId: 'session-1',
    })).resolves.toEqual({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' });
    expect(signedRootAction).not.toHaveBeenCalled();
    expect(http.get).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', { status: 'ready', provenance: 'authenticated', features: { features: { automations: { enabled: true } }, capabilities: {} } }],
    ['malformed', { status: 'ready', provenance: 'authenticated', features: { features: { automations: { enabled: true }, workflows: { enabled: 'yes' } }, capabilities: {} } }],
    ['disabled', { status: 'ready', provenance: 'authenticated', features: { features: { automations: { enabled: true }, workflows: { enabled: false } }, capabilities: {} } }],
  ])('fails %s workflow availability before any storage effect', async (_name, snapshot) => {
    const deps = createCliActionDeps({
      token: 'token', credentials: { token: 'token', encryption: null }, sessionId: 'session-1',
      rawSession: { path: process.cwd(), machineId: 'machine-1' },
      getCurrentSessionBackendTarget: () => ({ kind: 'backend', backendId: 'codex', sourceKind: 'built_in' }),
      resolveServerFeaturesSnapshot: () => snapshot as never,
      mode: 'plain', ctx: null,
    });

    await expect(deps.workflowAction!({
      actionId: 'workflow.run.start',
      input: { runId: '33333333-3333-4333-8333-333333333333', source: { kind: 'inline', definition: { blocks: ['work'] } } },
      context: { surface: 'agent', defaultSessionId: 'session-1' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'feature_disabled', details: { featureId: 'workflows' } });
    expect(http.get).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });

  it('resolves project from executionContext.defaultSessionId during automatic consent when externalActionTarget is a machine without a project', async () => {
    const app = Fastify();
    const features = registerAccountHomeHttp(app, { accountId: 'account-1', serverId: 'srv_consent' });
    const artifacts = registerPlainArtifactRoutes(app, 'account-1');
    const sourceSessionId = 'c123456789012345678901234';
    const workflowId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const definition = validateWorkflowDefinition({ version: 1, defaults: {}, blocks: [
      { kind: 'action', id: 'check', actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'echo ok' } } },
    ] }).normalizedDefinition!;
    artifacts.seed(
      workflowId,
      encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId: workflowId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Profile check' } }),
      encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) }),
    );
    app.get(`/v2/sessions/${sourceSessionId}`, async () => ({
      session: createSessionRecordFixture({
        id: sourceSessionId,
        encryptionMode: 'plain',
        metadata: JSON.stringify({ machineId: 'machine-1', path: '/member/repo' }),
      }),
    }));
    const createdBodies: Array<{ body?: unknown }> = [];
    app.post('/v3/automations', async request => {
      createdBodies.push({ body: request.body });
      const parsed = AutomationDefinitionCreateRequestSchema.parse(request.body);
      return AutomationDefinitionDetailSchema.parse({
        id: parsed.automationId,
        name: parsed.name,
        description: parsed.description ?? null,
        enabled: parsed.enabled,
        targetType: null,
        existingSessionId: null,
        templateVersion: 1,
        lastRunAt: null,
        createdAt: 1,
        updatedAt: 1,
        workflowDefinitionId: parsed.workflowDefinitionId ?? null,
        scopeSessionId: null,
        executionRecipe: parsed.executionRecipe,
        assignments: (parsed.assignments ?? []).map(assignment => ({
          ...assignment,
          enabled: assignment.enabled ?? true,
          priority: assignment.priority ?? 0,
          updatedAt: 1,
        })),
        triggers: (parsed.triggers ?? []).map(item => ({
          ...item.trigger,
          id: item.triggerId,
          revision: 0,
          createdAt: 1,
          updatedAt: 1,
          triggerDefinitionEnvelope: null,
        })),
      });
    });
    const baseGet = http.get.getMockImplementation();
    const basePost = http.post.getMockImplementation();
    const baseRequest = http.request.getMockImplementation();
    const injectMockHttp = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, data?: unknown, headers?: Record<string, string>) => {
      const parsedUrl = new URL(url);
      const res = await app.inject({
        method,
        url: parsedUrl.pathname + parsedUrl.search,
        ...(data === undefined ? {} : { payload: data as Record<string, unknown> }),
        headers,
      });
      if (res.statusCode >= 400) throw Object.assign(new Error(`HTTP ${res.statusCode}`), { response: { status: res.statusCode, data: res.json() } });
      return { status: res.statusCode, data: res.json() };
    };
    http.get.mockImplementation(async (url: string, config?: { headers?: Record<string, string> }) => {
      const parsedUrl = new URL(url);
      if (parsedUrl.hostname === 'consent-home.test') {
        return injectMockHttp('GET', url, undefined, config?.headers);
      }
      if (parsedUrl.pathname === `/v2/sessions/${sourceSessionId}`) {
        return {
          status: 200,
          data: {
            session: createSessionRecordFixture({
              id: sourceSessionId,
              active: true,
              encryptionMode: 'plain',
              metadata: JSON.stringify({ machineId: 'machine-1', path: '/member/repo' }),
            }),
          },
        };
      }
      return baseGet ? baseGet(url, config as never) : { status: 404, data: {} };
    });
    http.post.mockImplementation(async (url: string, data?: unknown, config?: { headers?: Record<string, string> }) => {
      const parsedUrl = new URL(url);
      if (parsedUrl.hostname === 'consent-home.test') {
        return injectMockHttp('POST', url, data, config?.headers);
      }
      return basePost ? basePost(url, data, config as never) : { status: 404, data: {} };
    });
    http.request.mockImplementation(async (config: { method?: string; url: string; data?: unknown; headers?: Record<string, string> }) => {
      const parsedUrl = new URL(config.url);
      if (parsedUrl.hostname === 'consent-home.test') {
        const method = String(config.method ?? 'GET').toUpperCase() as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
        const res = await app.inject({
          method,
          url: parsedUrl.pathname + parsedUrl.search,
          ...(config.data === undefined ? {} : { payload: config.data as Record<string, unknown> }),
          headers: config.headers,
        });
        return { status: res.statusCode, data: res.json() };
      }
      return baseRequest ? baseRequest(config as never) : { status: 404, data: {} };
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(features));
    try {
      const deps = createCliActionDeps({
        token: workflowAccountPersonToken,
        credentials: { token: workflowAccountPersonToken, encryption: null, credentialProvenance: 'stored_session' },
        sessionId: 'cli-global',
        mode: 'plain',
        ctx: null,
        serverId: 'consent-home',
        serverIdentityId: 'srv_consent',
        serverHttpBaseUrl: 'https://consent-home.test',
        isCredentialCurrent: async () => true,
        resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features }) as never,
      });
      const allowInput = {
        selection: {
          automationId: 'author-auto',
          triggerId: AutomationTriggerIdSchema.parse('author-trigger'),
          triggerRevision: 1,
          workflowId,
          workflowRevision: 1,
          ownerAccountId: 'author-account',
          actionIds: ['session.message.send'],
          phase: 'before' as const,
          mode: 'wait' as const,
          onFailure: 'refuse' as const,
          consent: { status: 'missing' as const },
        },
        context: {
          surface: 'cli' as const,
          authority: 'present_user' as const,
          actionCaller: { kind: 'host' as const },
          runtimeAccountId: 'account-1',
          actionRequestId: 'consent-req-1',
          serverId: 'consent-home',
          serverIdentityId: 'srv_consent',
        },
        executionContext: {
          surface: 'cli' as const,
          authority: 'present_user' as const,
          actionCaller: { kind: 'host' as const },
          serverId: 'consent-home',
          serverIdentityId: 'srv_consent',
          defaultSessionId: sourceSessionId,
          defaultSessionMachineId: 'machine-1',
          externalActionTarget: { kind: 'machine' as const, machineId: 'machine-1' },
        },
        decisionInput: {
          artifactId: 'approval-1',
          decision: 'approve' as const,
          triggerConsent: { automationId: 'author-auto', triggerId: AutomationTriggerIdSchema.parse('author-trigger'), decision: 'allow' as const },
        },
      };
      const consent = await deps.actionAutomations!.allowConsent!(allowInput);
      expect(consent).toMatchObject({ automationId: expect.any(String), triggerId: expect.any(String), ownerAccountId: 'account-1' });
      expect(createdBodies).toHaveLength(1);
      expect(createdBodies[0]?.body).toMatchObject({ executionRecipe: { workflow: { t: 'plain', v: {
        workspace: { directory: '/member/repo' },
      } } } });
      clearActiveAccountSettingsSnapshot();
      await expect(deps.actionAutomations!.allowConsent!({
        ...allowInput,
        context: { ...allowInput.context, actionRequestId: 'consent-req-2' },
      })).rejects.toThrow('approval_required');
      expect(createdBodies).toHaveLength(1);
    } finally {
      fetchMock.mockRestore();
      await app.close();
    }
  });
});
