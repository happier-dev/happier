import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { decodeBase64 } from '@happier-dev/protocol';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { registerSessionClientRuntimeHandlers } from '@/api/session/client/executionRuns/registerSessionClientRuntimeHandlers';
import { deriveScopedWorkProofKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { encrypt } from '@/api/encryption';
import { resolveDefaultDirectoryForMachine } from '../../../../ui/sources/utils/sessions/machineDefaultDirectory';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { deleteRetainedExecutionRunHistory, readRetainedExecutionRunRecord, retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import * as processIdentityReader from '@/daemon/processIdentity';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import { configuration } from '@/configuration';
import { admitAgentIsolationLaunchForHost } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createRunnerIsolationIdentity } from '@/daemon/agentRuntime/runnerIsolationIdentity';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority,
  HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { createRunnerExecutionRunSnapshots } from '@/daemon/agentRuntime/runnerExecutionRunSnapshots';
import { projectRunnerDaemonPluginServicesFailure } from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import { AgentRuntimeDaemonServiceRequestV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { WorkflowAcceptedAuthorizationV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createWorkflowRunMachineTransport } from '@/daemon/workflows/workflowMachineTransport';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1, sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeMachineInstallationKeyFingerprintV1, computeMachineInstallationKeyFingerprintsV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { sealExternalActionRequestV2, openExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { prepareAccountSettingsV2Content } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createAccountSealCurrentnessFixture, createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { resolveRolesSnapshotV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { snapshotSessionRolesAtSpawnV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { createAccountArtifactStore, createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { encodeRequesterCredentials, type StoredCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { createSocketRpcAbortError } from '@happier-dev/sync-client';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/socketRpc';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema, parseExternalActionDaemonDispatchResult } from '@happier-dev/protocol/actions/externalActionApi';
import type { RpcHandler, RpcRequest } from '@/api/rpc/types';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { accountSettingsParse, DEFAULT_PROVIDER_SETTINGS_V1, formatSharedSavedSecretRefV1, ProviderSettingsV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { ProviderBoundModelRefSchema } from '@happier-dev/protocol/providers/selection/v1';
import { lendRunProviderKeysV1, listRunProviderKeyRefsV1, readRunProvidersV1 } from '@happier-dev/protocol/workflows/workflowRunProvidersV1';
import { sealConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import type { WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import { resolveExecutionRunConnectedServicesSelection } from '@/agent/runtime/bridges/executionRun/runtime/connectedServicesEnv';
import { prepareExecutionRunRuntimeProviderLaunch } from '@/agent/runtime/bridges/executionRun/runtime/providerPreparation';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import axios from 'axios';
import { answerOtherComputerSignIn, createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationRequestV1Schema, projectExternalActionTeamQuotaEnvelopeResourceIdV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { ActionsSettingsV1Schema, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1, MACHINE_PLAIN_DATA_KEY_MARKER, projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { readInitialReviewEngineRunSelectionV1 } from '@happier-dev/protocol/actions/executor/review/engineRunSelection';
import { createActionExecutor, computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { projectExternalActionRequesterInvocationV1, sealManagedControllerActionCodecV1, sealExternalActionRequesterAccountContextV1, sealRestrictedReviewBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createReviewRecordPortV1, ReviewArtifactBodyV1Schema, ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { WorkflowRunStartRequestV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { decodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { withConfiguredDaemonTestHome, writeDaemonStateFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createStartingMachinePoolWorkers } from '@/daemon/lifecycle/startingMachinePoolWorkers';
import { deriveConnectedServiceRunMaterializeToken } from '@/daemon/connectedServices/runs/capabilityToken';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { createTestGitScmBackendRegistry } from '@/scm/rpc/__tests__/testRpcHarness';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { type RequesterAccountActionContext, prepareInstalledRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionProjection';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';

import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { enableLocalSessionRpcCalls, registerLocalSessionRpcTarget, resolveLocalSessionRpcRoute, type LocalSessionRpcActionContext } from '@/session/transport/rpc/localSessionRpcChannel';
import { readPendingRunReviewSignIns, retirePendingRunHandoversForHost } from '@/daemon/connectedServices/runs/pendingRunTeamAccount';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { logger } from '@/ui/logger';
import { authorizeMachineRpcRequest, readMachineRpcAdmissionCurrent } from '@/api/machine/machineRpcAuthorization';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createCapabilitiesService } from '@/capabilities/service';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { acquireExecutionRunRuntimeSnapshot } from '@/rpc/handlers/executionRuns/acquireExecutionRunRuntimeSnapshot';
import { readRunRequesterAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import type { ApiMachineClient } from '@/api/apiMachine';
import { createExecutionRunConnectedServicesRunnerIdentityCapture } from '@/daemon/connectedServices/runs/runnerIdentity';
import { createDeferred } from '@/testkit/async/deferred';
import { createCliReviewCommentActionExecutorFromCredentials, resolveCliReviewCommentPrincipalSigningContext } from '@/agent/reviews/comments/executor';
import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { REVIEW_COMMENT_PRINCIPAL_HEADER_V1, ReviewCommentPrincipalHeaderV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import {
  deriveReviewCommentStructuralMutationV1, ReviewCommentCommitMutationRequestV1Schema,
  ReviewCommentPrepareMutationRequestV1Schema, type ReviewCommentPreparedRecordV1,
} from '@happier-dev/protocol/reviews/comments/mutation';
import { StoredReviewCommentV1Schema, type StoredReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { ReviewCommentMutationBatchRequestV1Schema } from '@happier-dev/protocol/reviews/comments/transport';
import { deriveAdmittedDetachedReviewIdV1, ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_LIST_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ReviewNativeNewRoundResultV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { deriveExecutionRunIdFromActionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { openRunStartChoicesReceiptV1, sealRunStartChoicesReceiptV1 } from '@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';

const reviewRuntimeOptions = vi.hoisted(() => [] as Array<Parameters<typeof import('@/agent/runtime/bridges/executionRun/createExecutionRunBridgeRuntime').createExecutionRunBridgeRuntime>[0]>);
const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
vi.mock('node:fs', async importOriginal => createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>()));

let reviewTurn: ReturnType<typeof createDeferred<void>> | undefined;
let overlappingReviewTurn: typeof reviewTurn;
let reviewReturnsFinding = true;
let reviewDeliveries = 0;
let materializeReviewPool: Parameters<typeof import('@/agent/runtime/bridges/executionRun/runtime/connectedServicesEnv').resolveExecutionRunConnectedServicesEnv>[0]['requestMaterialization'];

// The vendor process is the boundary. The receiver still admits and retains the Run.
vi.mock('@/agent/runtime/bridges/executionRun/createExecutionRunBridgeRuntime', () => ({
  createExecutionRunBridgeRuntime: (options: (typeof reviewRuntimeOptions)[number]) => {
    reviewRuntimeOptions.push(options);
    const turn = reviewTurn;
    const materialize = materializeReviewPool;
    const runtime = createTestExecutionRunHostRuntime({
      ...(turn ? { onWaitForTurnCompletion: () => (overlappingReviewTurn ?? turn).promise,
        resumeSupported: true, providerSessionId: 'reviewer-conversation' } : {}),
      ...(materialize ? { onProvisionRuntime: async () => {
        const { resolveExecutionRunConnectedServicesEnv } = await import('@/agent/runtime/bridges/executionRun/runtime/connectedServicesEnv');
        if (!options.runId || !options.connectedServices) throw new Error('Expected the Review’s selected pool');
        await resolveExecutionRunConnectedServicesEnv({
          runId: options.runId, backendId: options.backendId, backendSourceKind: 'built_in', agentCatalogEntry: null,
          launchAuthority: options.launchAuthority, cwd: options.cwd,
          resolvedSelection: { bindings: options.connectedServices, source: 'explicit', hadCredentials: true },
          requestMaterialization: materialize,
        });
      } } : {}),
    });
    if (!turn) return runtime;
    return { ...runtime, async deliverInput(...args: Parameters<typeof runtime.deliverInput>) {
      reviewDeliveries++;
      const [, input] = args;
      const answersQuestion = input.text.includes('Where is it checked?');
      runtime.emitMessage({ type: 'model-output', fullText: JSON.stringify(answersQuestion ? { answerMarkdown: 'In the input parser.' } : {
        reviewOutcome: 'complete', summary: 'One place to check.', overviewMarkdown: 'One place to check.',
        findings: reviewReturnsFinding ? [{ id: 'guest-finding', title: 'Validate input', severity: 'high', category: 'correctness', summary: 'Reject invalid input.' }] : [],
        questions: [], assumptions: [],
      }) });
      return runtime.deliverInput(...args);
    } };
  },
}));

const requesterReviewer = { roleId: 'reviewer', workspaceWrites: 'allow' as const,
  instructionsOverride: [{ kind: 'inline' as const, id: 'guest-rules', scope: 'session' as const, text: 'Apply the guest’s review rules.' }] };
const ownerReviewer = { ...requesterReviewer,
  instructionsOverride: [{ ...requesterReviewer.instructionsOverride[0]!, text: 'Apply the computer owner’s review rules.' }] };
const reviewSignInAccount = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'guest-choice' };
const secondReviewSignInAccount = { ...reviewSignInAccount, accountId: 'guest-second-choice' };
const reviewSignInSelectionFor = (profileId: string) => ({ v: 2 as const, bindingsByServiceId: {
  'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId },
} });
const reviewSignInSelection = reviewSignInSelectionFor(reviewSignInAccount.accountId);
const secondReviewSignInSelection = reviewSignInSelectionFor(secondReviewSignInAccount.accountId);
const reviewPoolService = { pluginId: 'happier.agent.codex', localId: 'openai-codex' } as const;
const reviewPoolModel = { kind: 'team_credential_provider_model', teamId: 'review-team', resourceId: 'review-credential',
  expectedResourceRevision: 3, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'review-model', deliveryMode: 'brokered' } as const;
const reviewPoolSelection = { v: 2 as const, bindingsByServiceId: {
  'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'group' as const, groupId: 'review-pool' },
} };
const requesterId = 'review-requester';
const machineId = 'review-machine';
const homeId = 'srv_review';
const actionId = 'review.start';
const sessionId = 'c123456789012345678901234';
const otherSessionId = 'c223456789012345678901234';
const retainedRunId = 'finished-review-run';
const target = { kind: 'machine' as const, machineId };
const tokenFor = (accountId: string, authority: 'present_user' | 'account_automation' = 'present_user') =>
  `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 7,
    provenance: { v: 1, kind: 'account', authority } })).toString('base64url')}.signature`;

type ReviewRequest = Readonly<{
  /** Another Account installed this Machine. */
  installedAccountId?: string;
  encrypted?: boolean;
  detachedEngine?: boolean;
  useAppDefaultFolder?: true;
  /** Home cancels the caller's request before the Run exists, with its start answered, or with that answer lost. */
  cancelReviewAt?: 'readiness' | 'started' | 'answer lost';
  /** This computer stops being the installed host in the same moment. */
  hostStopped?: true;
  transportDisconnected?: true;
  /** Starts the way a Workflow step does: prepared first, then run. */
  prepared?: true;
  /** After the reply was lost, the person stops the Run. */
  stopAfterCancel?: true;
  replayAfterLostReply?: boolean;
  replayFinishedProjectReview?: true;
  replayNewRoundAfterLostReply?: true;
  overlappingNewRound?: 'fresh' | 'continued';
  /** 'left': the first caller is gone by the time the held write goes on. */
  replayDuringPreparation?: 'waiting' | 'left';
  /** The repeat arrives the moment the first caller leaves, while its start is still ending. */
  repeatWhileEnding?: true;
  attachedEngine?: boolean;
  isolatedReviewer?: 'role' | 'engine';
  signedCliRound?: true;
  planStepsGuidance?: boolean;
  accountRoundSignIn?: true;
  /** As the command line asks: the Session's uncommitted changes, without naming its folder. */
  sessionChanges?: boolean;
  stopAttached?: boolean;
  restrictedDaemonBearer?: boolean;
  twoReviewers?: boolean;
  provider?: Readonly<{ selection: ReturnType<typeof ProviderBoundModelRefSchema.parse>;
    signIns: Pick<WorkflowRunSignInsV1, 'providers' | 'providerKeys'> }>;
  /** Asks for a new round of a finished Run this Machine keeps, started by this Account, instead of a new Review. */
  newRoundOf?: Readonly<{ startedBy: string; sessionId?: string }>;
  restricted?: boolean;
  restrictedInstallation?: boolean;
  /** An agent Session, not the person, asks for the Review. */
  agentSession?: boolean;
  /** That Session runs on the sign-in the Home made for this Machine. */
  guestSignIn?: boolean;
  /** An ordinary Account request names a different person's Session in its private box. */
  unsignedForeignCaller?: boolean;
  /** Where the attached Review takes its model and account. */
  payer?: 'shared pool' | 'own account' | 'empty pool' | 'inherit session';
  /** The Session's own facts as this requester's Home reports them. */
  session?: 'readable' | 'another person' | 'another Machine';
  rightWithdrawnBeforeStart?: boolean;
  /** The sender writes its own admitted Session into the authorization it sends. */
  forgedAdmission?: boolean;
  executorKeyPin?: 'missing' | 'mismatched';
  checkOtherTarget?: boolean;
  repeatReviewerFromRunRead?: boolean;
  replayDetachedRound?: true;
  tryApp?: boolean;
  checkRunProofRequired?: boolean;
  checkClaimedWorkflow?: boolean;
  /** Runs inside the admitted request, with the context the real ingress produced. */
  afterStart?: (execute: ReturnType<typeof createCliActionExecutorFromCredentials>['execute'],
    context: ActionExecutorContext) => Promise<void>;
}>;

const reviewInput = (reviewedSessionId: string) => ({
  sessionId: reviewedSessionId, cwd: '/repo', scope: 'repository', instructions: 'Review this.',
  reviewers: [{ kind: 'model', launch: {
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
    executionTarget: { serverId: homeId, machineId }, directory: { kind: 'path', path: '/repo' },
  } }],
});

/** Sends one Review through the daemon's real ingress and the requester's real executor. */
async function startReview(request: ReviewRequest = {}) {
  const homeVerifications = { ingress: 0, fresh: 0, otherTarget: 0, replay: 0 };
  let verificationPhase: keyof typeof homeVerifications = 'ingress';
  const actionId = request.newRoundOf ? 'review.new_round' as const : 'review.start' as const;
  const vendorFetch = globalThis.fetch;
  const channel = await createRequesterCurrentnessSocketHarness();
  const receiverStages: string[] = [];
  const homeUrl = channel.serverUrl;
  const restrictedAttachedReview = request.attachedEngine && request.restrictedInstallation;
  let relaySessionStart: ((packet: RpcRequest) => Promise<unknown>) | undefined;
  let receivedReviewAdmission: LocalSessionRpcActionContext | undefined;
  channel.server.on('connection', socket => socket.on(SOCKET_RPC_EVENTS.CALL, async (call: RpcRequest, answer: (reply: unknown) => void) => {
    const signedRound = request.signedCliRound && call.method === `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_ACTION}`;
    if ((call.method === `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}` || signedRound) && relaySessionStart) {
      if (socket.handshake.auth.token !== tokenFor(requesterId)
        && !(signedRound && socket.handshake.auth.token === createOtherComputerSignInToken(requesterId, machineId))) {
        answer({ ok: false, errorCode: 'RPC_FORBIDDEN', error: 'Invalid Session owner' });
        return;
      }
      const result = await relaySessionStart({
        ...call,
        callerAuthority: signedRound ? 'account_automation' : 'present_user',
        authorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' },
      });
      answer({ ok: true, result });
      return;
    }
    answer(call.method === `${sessionId}:${SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1}`
      ? { ok: true, result: { sessionId, turnId: 'asking-turn', selection: { status: 'applied',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }, modelId: null, connectedServices: null } } }
      : { ok: false, errorCode: 'method_not_found', error: 'method_not_found' });
  }));
  try { return await withConfiguredDaemonTestHome({ prefix: 'happier-admitted-review-', machineId,
    env: { HAPPIER_SERVER_URL: homeUrl, HAPPIER_ACTIVE_SERVER_ID: homeId, HAPPIER_EXPERIMENTAL_EXECUTION_RUNS: '1',
      [HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]: undefined } }, async ({ homeDir }) => {
    resetServerFeaturesClientForTests();
    const cwd = join(homeDir, 'review-repository');
    const actionTarget = request.replayFinishedProjectReview ? { ...target, project: { machineId, directory: cwd } } : target;
    if (request.useAppDefaultFolder) {
      vi.stubEnv('HOME', cwd);
      vi.stubEnv('USERPROFILE', cwd);
      onTestFinished(() => vi.unstubAllEnvs());
    }
    const nativeEngine = request.detachedEngine || request.attachedEngine;
    const usesSharedPool = request.payer === 'shared pool';
    const inheritsSession = request.payer === 'inherit session';
    const hasSharedPool = usesSharedPool || inheritsSession;
    const sessionChoice = { modelId: 'session-model', connectedServices: reviewSignInSelectionFor('session-account') };
    const emptyPool = request.payer === 'empty pool';
    if (nativeEngine) {
      mkdirSync(cwd);
      execFileSync('git', ['init', '--quiet', cwd]);
      writeFileSync(join(cwd, 'change.txt'), 'Original file.\n');
      execFileSync('git', ['-C', cwd, 'add', 'change.txt']);
      execFileSync('git', ['-C', cwd, '-c', 'user.name=Review fixture', '-c', 'user.email=review@example.invalid',
        'commit', '--quiet', '--allow-empty', '-m', 'Review fixture base']);
      writeFileSync(join(cwd, 'change.txt'), 'Review this file.\n');
    }
    const installation = await readOrCreateInstallationIdentity();
    const installationKey = Buffer.from(readInstallationMlDsa65PublicKey(installation), 'base64url');
    const installationPrivateKey = Buffer.from(installation.privateKey, 'base64url');
    const custodianAccountId = request.installedAccountId ?? requesterId;
    const token = tokenFor(requesterId);
    const mode = request.encrypted ? 'e2ee' as const : 'plain' as const;
    const credentials: StoredCredentials = { token, encryption: request.encrypted
      ? { type: 'legacy', secret: new Uint8Array(32).fill(41) } : null };
    const installedToken = request.restrictedDaemonBearer
      ? `fixture.${Buffer.from(JSON.stringify({ sub: custodianAccountId, sid: 'fixture-machine-sign-in', tokenEpoch: 7,
        provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
        restrictedMachine: { v: 1, homeId, machineId, installationId: installation.installationId },
      })).toString('base64url')}.signature`
      : tokenFor(custodianAccountId);
    const installed: StoredCredentials = { token: installedToken, encryption: request.encrypted && !request.restrictedInstallation
      ? { type: 'legacy', secret: new Uint8Array(32).fill(79) } : null };
    const currentness = { ...await createAccountSealCurrentnessFixture(credentials, homeId), accountScopedWriteV2At: null };
    const settings = { actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: {},
      approvalWaivedSurfaces: { [actionId]: ['ui', 'agent'] } }) };
    const promptChoice = (planStepsGuidance: boolean | undefined) => planStepsGuidance === undefined ? {}
      : { codingPromptBehaviorV1: { v: 1 as const, planStepsGuidance } };
    const settingsContent = prepareAccountSettingsV2Content({ credentials, raw: { ...settings, ...promptChoice(request.planStepsGuidance) },
      envelopeKind: request.encrypted ? 'encrypted' : 'plain', writePolicy: admitAccountWritePolicy(currentness), randomBytes });
    const installedSettingsContent = prepareAccountSettingsV2Content({ credentials: installed,
      raw: { ...settings, rolesV1: { overrides: { reviewer: ownerReviewer } },
        ...promptChoice(request.planStepsGuidance === undefined ? undefined : !request.planStepsGuidance) },
      envelopeKind: installed.encryption ? 'encrypted' : 'plain',
      writePolicy: installed.encryption ? admitAccountWritePolicy(currentness) : admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), randomBytes });
    const material = resolveCliAccountScopedCryptoMaterial(credentials);
    const inspectRunner = !request.cancelReviewAt && request.detachedEngine && request.encrypted && !request.restricted && !request.newRoundOf
      && !request.agentSession && custodianAccountId !== requesterId;
    const inspectPlainFindings = request.detachedEngine && !request.encrypted && !request.restricted
      && !request.restrictedInstallation && !request.newRoundOf && !request.agentSession
      && (custodianAccountId !== requesterId || request.replayDetachedRound);
    const turn = inspectRunner || inspectPlainFindings || request.attachedEngine || request.cancelReviewAt
      ? createDeferred() : undefined;
    if (turn) onTestFinished(() => turn.resolve());
    // Foreign encrypted requests carry only independent invocation and Review keys.
    // The requester's Account root is used here, on the sending side, to wrap the Review key.
    const invocationMaterial = material ? { type: 'dataKey' as const, machineKey: randomBytes(32) } : null;
    const reviewKey = material ? randomBytes(32) : null;
    const restrictedReviewBirth = material?.contentRoot && reviewKey ? await sealRestrictedReviewBirthV1({
      accountId: requesterId, homeId, contentRoot: material.contentRoot, dataKey: reviewKey, currentness, randomBytes,
    }) : undefined;
    const authentication = { kind: request.guestSignIn ? 'terminal' as const : 'account' as const, tokenEpoch: 7 };
    const binding = { accountId: requesterId, authentication,
      serverIdentityId: homeId, actionId, requestId: 'review-request', target };

    const { sessionId: reviewedSessionId, ...review } = reviewInput(sessionId);
    const tryStep = request.tryApp ? { steps: [{ kind: 'try', instructions: 'Try the saved filter.',
      reviewers: review.reviewers, tryIt: { app: { url: 'https://ledger.example.test' },
        targets: [{ targetId: 'ledger-browser', kind: 'browser' }] } }] } : {};
    const plainEnvelope = { v: 1 as const, requestId: 'review-request', target: actionTarget,
      ...(!request.encrypted && !request.restrictedInstallation && request.provider ? { workflowRunProviderSignIns: request.provider.signIns } : {}),
      input: request.newRoundOf ? { runId: retainedRunId,
        ...(request.newRoundOf.sessionId ? { sessionId: request.newRoundOf.sessionId } : { target: { kind: 'detached' as const } }) }
        : request.attachedEngine
        ? { sessionId: reviewedSessionId, ...(request.sessionChanges ? {} : { cwd, scope: 'repository' as const }), instructions: review.instructions,
          reviewers: [{ kind: 'engine' as const, engineId: 'codex',
            ...(request.isolatedReviewer === 'role' ? { roleId: requesterReviewer.roleId } : {}),
            ...(request.signedCliRound ? { modelId: 'fixture-review-model' } : {}),
            ...(!inheritsSession ? { connectedServices: usesSharedPool || emptyPool ? reviewPoolSelection
              : restrictedAttachedReview || request.payer === 'own account' ? reviewSignInSelection : null } : {}),
            ...(hasSharedPool ? { runnerAgentTarget: { kind: 'agent' as const,
              identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } : {}) },
            ...(request.twoReviewers ? [{ kind: 'engine' as const, engineId: 'codex',
              connectedServices: secondReviewSignInSelection }] : [])] }
        : request.detachedEngine
        ? { ...review, target: { kind: 'detached' as const },
          cwd: request.useAppDefaultFolder ? resolveDefaultDirectoryForMachine({
            machineId, machines: [], recentPaths: [],
            ownStatus: { protection: 'setup_pending', status: { kind: 'member_not_prepared' } },
          }) : cwd,
          ...(request.encrypted ? { scope: 'changes' as const,
            reviewers: [{ kind: 'engine' as const, engineId: 'roborev', connectedServices: reviewSignInSelection, options: { panel: 'none' },
              runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
              ...(request.provider ? { modelSelection: request.provider.selection } : {}) }] }
            : { reviewers: [{ kind: 'engine' as const, engineId: 'codex', connectedServices: null,
              ...(request.provider ? { modelSelection: request.provider.selection } : {}) }] }) }
        : (request.unsignedForeignCaller || request.restricted) ? { ...review, target: { kind: 'detached' as const } }
        : { ...review, ...tryStep, sessionId: reviewedSessionId } };
    const attachedChoice = restrictedAttachedReview && !request.twoReviewers
      ? readInitialReviewEngineRunSelectionV1(plainEnvelope.input, { allowAttached: true }) : undefined;
    if (restrictedAttachedReview && !request.twoReviewers) {
      expect(attachedChoice?.selection.connectedServices).toEqual(reviewSignInSelection);
    }
    const envelope = ExternalActionRequestEnvelopeSchema.parse(material ? sealExternalActionRequestV2({
      writePolicy: admitAccountWritePolicy(currentness), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      binding, material: invocationMaterial!, input: plainEnvelope.input, randomBytes,
    }) : plainEnvelope);
    const sessionActionOrigin = { v: 1 as const, requestId: envelope.requestId, sourceTurnId: 'asking-turn',
      callerPermissionMode: 'default' as const,
      caller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 } };
    const machineAdmission = { actorAccountId: requesterId, custodianAccountId, machineId,
      installationId: installation.installationId, role: 'manage' as const, encryptionMode: mode };
    const rootAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'review-root', binding: {
      accountId: requesterId, custodianAccountId, authentication,
      accountEncryptionMode: mode, serverIdentityId: homeId, machineId, installationId: installation.installationId,
      actionId, requestId: envelope.requestId, target: actionTarget, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      ...(request.agentSession ? { sessionActionOrigin,
        sessionActionSource: { machineId, installationId: installation.installationId } } : {}),
    } });
    const recipient = await readOwnInstallationRecipient(installation);
    const installationPublication = {
      id: machineId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
      managedMachineRef: null, accessClass: 'full', installationId: installation.installationId,
      installationMlDsa65PublicKey: installationKey.toString('base64url'),
      installationXWingPublicKey: encodeBase64(recipient.installationXWing.publicKey, 'base64url'),
    };
    const accountAuthorization = request.encrypted || request.restrictedInstallation ? rootAuthorization : sealExternalActionRequesterAccountContextV1({ authorization: rootAuthorization,
      credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials), purpose: { kind: 'external_action' }, ...recipient, randomBytes,
      ...(request.agentSession ? {} : {
        invocation: request.unsignedForeignCaller ? {
          caller: { kind: 'session' as const, sessionId: otherSessionId, starterDepth: 0, turnDepth: 0 },
          surface: 'agent' as const, authority: 'account_automation' as const, callerPermissionMode: 'default' as const,
          defaultSessionId: otherSessionId,
        } : { caller: { kind: 'host' as const }, surface: 'ui' as const, authority: 'present_user' as const } }) });

    const invocation = projectExternalActionRequesterInvocationV1({ actionId, target: actionTarget,
      account: { accountId: requesterId, serverId: homeId }, context: request.agentSession
        ? { actionCaller: sessionActionOrigin.caller, surface: 'agent', authority: 'account_automation',
          callerPermissionMode: 'default', defaultSessionId: sessionId }
        : { actionCaller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
      requesterPolicy: { requestId: envelope.requestId, input: plainEnvelope.input,
        settings: settings.actionsSettingsV1, settingsVersion: 1 } });
    if (!invocation || 'ok' in invocation) throw new Error('Requester invocation could not be projected');
    const reviewer = request.repeatReviewerFromRunRead ? ReviewStartInputSchema.parse(plainEnvelope.input).reviewers[0] : undefined;
    const reviewChoicesReceipt = reviewer?.kind === 'engine' && material?.contentRoot
      ? sealRunStartChoicesReceiptV1(material.contentRoot, {
        ...rootAuthorization.binding, runId: deriveExecutionRunIdFromActionRequestId(envelope.requestId),
      }, [{ reviewer }], randomBytes)
      : undefined;
    const authorization = request.encrypted ? sealManagedControllerActionCodecV1({
      authorization: { v: 1, token: 'review-root', binding: { ...accountAuthorization.binding,
        ...(request.restricted || request.restrictedInstallation ? { restrictedTarget: true } : {}),
        restrictedReviewStartCodec: true, admittedMachineRole: 'manage' } },
      material: invocationMaterial!, invocation,
      restrictedReviewBirth: restrictedReviewBirth && request.planStepsGuidance !== undefined
        ? { ...restrictedReviewBirth, codingPromptBehaviorV1: accountSettingsParse({
          codingPromptBehaviorV1: { v: 1, planStepsGuidance: request.planStepsGuidance },
        }).codingPromptBehaviorV1 }
        : restrictedReviewBirth,
      ...((request.checkRunProofRequired || request.checkClaimedWorkflow) && material?.contentRoot ? {
        guestWorkKey: deriveScopedWorkProofKeyV1(material.contentRoot, {
          homeId, accountId: requesterId, installationId: installation.installationId,
        }),
      } : {}),
      // A Full guest's own Session holds their sign-in, so nothing else goes along for a Run in it.
      ...(nativeEngine && !request.restricted && !request.newRoundOf && !request.agentSession && (!request.attachedEngine || request.restrictedInstallation)
        && (custodianAccountId !== requesterId || request.restrictedInstallation) ? {
          runSignIns: { ...request.provider?.signIns, ...(reviewChoicesReceipt ? { reviewChoicesReceipt } : {}),
            defaultsByAgentTargetKey: {}, accounts: [
              ...(!restrictedAttachedReview || attachedChoice || request.twoReviewers ? [[reviewSignInAccount, 'guest-fixture-sign-in'] as const] : []),
              ...(request.twoReviewers ? [[secondReviewSignInAccount, 'guest-second-fixture-sign-in'] as const] : []),
            ].map(([account, accessToken]) => ({ account, content: {
              kind: 'connectedService' as const, authenticationModeId: 'oauth', credentialRevision: `csr_${'a'.repeat(22)}`,
              payload: { v: 1 as const, values: { accessToken } },
            } })) },
          reviewRoles: { changes: { status: 'ready' as const, overrides: { reviewer: requesterReviewer } },
            own: { status: 'ready' as const, entries: [] }, leftOut: [] },
        } : {}),
      ...recipient, randomBytes,
      executorKeyPin: request.executorKeyPin === 'missing' ? null : { machineId,
        ...computeMachineInstallationKeyFingerprintsV1({ installationMlDsa65PublicKey: request.executorKeyPin === 'mismatched'
          ? installationKeyPairFixture().publicKey : installationKey, installationXWingPublicKey: recipient.installationXWing.publicKey }) },
    }) : request.restrictedInstallation && request.provider ? sealManagedControllerActionCodecV1({
      authorization: { ...accountAuthorization, binding: { ...accountAuthorization.binding,
        restrictedTarget: true, admittedMachineRole: 'manage' } },
      material: { type: 'dataKey', machineKey: randomBytes(32) },
      backgroundStartMode: 'plain',
      runSignIns: { ...request.provider.signIns, defaultsByAgentTargetKey: {}, accounts: [] },
      ...recipient,
      randomBytes,
    }) : request.restricted || request.restrictedInstallation ? { v: 1 as const, token: 'review-root', binding: {
      ...accountAuthorization.binding, restrictedTarget: true as const, admittedMachineRole: 'manage' as const,
    } } : accountAuthorization;
    // Validate the actual sender-produced payload, including the sealed context, at the wire schema.
    expect(ExternalActionExecutionAuthorizationV1Schema.parse(authorization)).toEqual(authorization);
    const artifacts = new Map<string, Record<string, unknown> & { seq: number; headerVersion: number; bodyVersion: number }>();
    const overlap = request.overlappingNewRound ? {
      firstSaved: createDeferred<void>(), secondSaved: createDeferred<void>(), firstReplied: createDeferred<void>(),
    } : undefined;
    const enforcePlainAccounts = request.attachedEngine && !request.encrypted;
    const artifactAccount = (headers: Readonly<Record<string, unknown>> | undefined) => {
      if (!enforcePlainAccounts) return requesterId;
      if (headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === authorization.token
        && typeof headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] === 'string') return requesterId;
      if (headers?.Authorization === `Bearer ${token}`) return requesterId;
      if (headers?.Authorization === `Bearer ${installed.token}`) return custodianAccountId;
      return undefined;
    };
    const readWith = (artifactId: string, held: StoredCredentials) => runWithServerHttpBaseUrl(homeUrl, () => createAccountArtifactStore({
      accountContent: { accountId: held.token === token ? requesterId : custodianAccountId, encryption: held.encryption }, serverIdentityId: homeId,
      getAccountEncryptionMode: async () => mode,
    }).read(artifactId, { prepareRecipients: false, includeSharedAudience: false,
      authorizationHeaders: async () => ({ Authorization: `Bearer ${held.token}` }) }));
    const keptSessionKey = request.attachedEngine && request.encrypted ? new Uint8Array(32).fill(5) : undefined;
    const sessionMetadata = (metadata: object) => keptSessionKey
      ? encodeBase64(encrypt(keptSessionKey, 'dataKey', metadata), 'base64') : JSON.stringify(metadata);
    const sessionDataEncryptionKey = request.signedCliRound && keptSessionKey && material?.contentRoot
      ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session',
        contentRoot: material.contentRoot, dataKey: keptSessionKey, randomBytes })) : null;
    const sessionRow = (id: string) => ({ id, machineId: request.session === 'another Machine' ? 'another-machine' : machineId,
      seq: 0, createdAt: 1, updatedAt: 1, active: request.attachedEngine === true, activeAt: 1,
      encryptionMode: keptSessionKey ? 'e2ee' : 'plain', metadata: sessionMetadata({ machineId: request.session === 'another Machine' ? 'another-machine' : machineId,
        flavor: 'claude', path: request.attachedEngine ? cwd : '/repo' }), metadataVersion: 1, metadataLayoutVersion: 0, agentState: null, agentStateVersion: 0,
      dataEncryptionKey: sessionDataEncryptionKey, latestTurnStatus: 'completed', pendingCount: 0, pendingPermissionRequestCount: 0,
      pendingUserActionRequestCount: 0, effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
    const openedSessionReads: string[] = [];
    const homePaths: string[] = [];
    const collaboratorAccountId = 'review-collaborator';
    const emptyReviewPool = {
      v: 1, ref: { service: reviewPoolService, groupId: 'review-pool' }, incarnation: 'review-pool-incarnation',
      displayName: 'Review pool', policy: { v: 2 }, activeConnectedAccountId: null,
      generation: 1, runtimeStateRevision: 1, state: { v: 1 }, createdAt: 1, updatedAt: 1, members: [],
    };
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      if (request.payer) homePaths.push(`GET ${path}`);
      if (path === '/v1/account/profile') {
        if (emptyPool && config?.headers?.Accept === 'application/json;happier-account-profile-projection=connected-accounts-v1') {
          const collaborator = config.headers.Authorization === `Bearer ${tokenFor(collaboratorAccountId)}`;
          const id = collaborator ? collaboratorAccountId : requesterId;
          const group = collaborator ? { ...emptyReviewPool, displayName: 'Collaborator pool' } : emptyReviewPool;
          return { status: 200, data: { id, connectedAccountGroupsV4: [group] } };
        }
        return { status: 200, data: { id: requesterId } };
      }
      if (path === '/v2/account/settings') return { status: 200, data: { content: config?.headers?.Authorization === `Bearer ${installed.token}`
        && installed.token !== token ? installedSettingsContent : settingsContent, version: 1 } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness' || path === '/v1/account/encryption/seal-currentness') return { status: 200, data: request.payer && request.encrypted
        ? { ...currentness, accountScopedWriteV2At: 1 } : currentness };
      if (inheritsSession && path === '/v1/account/entity-rows/connected-accounts/purposes') {
        expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        return { status: 200, data: { status: 'present', revision: 1,
          content: sealConnectedAccountCatalogContentV1({
            mode: 'plain', material: null,
            record: { key: 'purposes', value: { v: 1, bindings: [{
              purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' },
              target: { kind: 'group', service: reviewPoolService, groupId: 'review-pool' },
            }] } },
          }),
        } };
      }
      if ((hasSharedPool || emptyPool) && path === '/v4/connect/qualified/group') return { status: 200, data: { group: {
        ...emptyReviewPool,
        ...(hasSharedPool ? { activeTeamCredentialMemberKey: 'shared' } : {}),
        members: hasSharedPool ? [{ v: 1, memberKey: 'shared', teamCredential: { teamId: reviewPoolModel.teamId, resourceId: reviewPoolModel.resourceId },
          state: { v: 1 }, priority: 1, enabled: true, createdAt: 1, updatedAt: 1 }] : [],
      } } };
      if (path === '/v2/sessions' || path === '/v2/sessions/archived') return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
      if (path.startsWith('/v2/sessions/')) {
        const requestedSessionId = path.split('/')[3]!;
        if (request.unsignedForeignCaller && requestedSessionId === otherSessionId) {
          expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
          return { status: 404, data: { error: 'Not Found' } };
        }
        if (request.session === 'another person') return { status: 403, data: { error: 'Forbidden' } };
        // The Home hides the guest's private Session from the computer's own Account.
        if (request.attachedEngine && custodianAccountId !== requesterId
          && config?.headers?.Authorization === `Bearer ${installed.token}`) return { status: 404, data: { error: 'Session not found' } };
        openedSessionReads.push(requestedSessionId);
        return { status: 200, data: { session: sessionRow(requestedSessionId) } };
      }
      if (nativeEngine && material?.contentRoot && path === `/v1/machines/${machineId}`) {
        const machineDataKey = randomBytes(32);
        const dataEncryptionKey = Buffer.from(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'machine',
          dataKey: machineDataKey, contentRoot: material.contentRoot, randomBytes })).toString('base64');
        return { status: 200, data: { machine: { ...installationPublication, dataEncryptionKey, storageMode: mode,
          managedMachineRef: null,
          metadata: request.payer ? encodeBase64(encrypt(machineDataKey, 'dataKey', {
            installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(decodeBase64(readInstallationMlDsa65PublicKey(installation), 'base64url')), installationXWingKeyFingerprint: computeMachineInstallationKeyFingerprintV1(recipient.installationXWing.publicKey),
            host: machineId, platform: 'linux',
            happyCliVersion: '0.3.0', homeDir: cwd, happyHomeDir: cwd,
          }), 'base64') : null, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
          access: { custodian: { accountId: custodianAccountId, displayName: 'Machine custodian' },
            role: machineAdmission.role, resourceMode: mode, accessState: 'ready' } } } };
      }
      if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: { ...installationPublication,
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, storageMode: 'plain',
        ...(request.payer ? { access: { custodian: { accountId: custodianAccountId, displayName: 'Machine custodian' },
          role: machineAdmission.role, resourceMode: mode, accessState: 'ready' } } : {}) } } };
      // This Account saved no Roles and no approval consents.
      if (path === '/v1/account/entity-rows/prompt-library') return { status: 200, data: { status: 'listed',
        rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
          content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) } };
      if (path === '/v1/artifacts') return { status: 200, data: { items: [], hasUnclassified: false,
        coverage: { status: 'complete', unclassifiedCount: 0 } } };
      if (request.isolatedReviewer === 'role' && path.startsWith('/v1/reviews/comments')) {
        expect(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toEqual(expect.any(String));
        const [, , , , commentId] = path.split('/');
        const stored = [...savedFindings, ...savedReplies];
        if (!commentId) return { status: 200, data: { items: stored.filter(item => item.structural.reviewId === config?.params?.reviewId), cursor: null } };
        const comment = stored.find(item => item.structural.id === commentId);
        return comment ? { status: 200, data: { comment } } : { status: 404, data: {} };
      }
      if (accessTakenAway && path.startsWith('/v1/artifacts/')) return { status: 401, data: { error: 'invalid_token' } };
      const artifact = artifacts.get(path.split('/')[3] ?? '');
      if (path.startsWith('/v1/artifacts/') && artifact?.ownerAccountId !== artifactAccount(config?.headers)) {
        return { status: 404, data: {} };
      }
      if (path.endsWith('/access/recipients') && artifact) return { status: 200, data: {
        artifactId: artifact.id, ownerAccountId: requesterId, access: 'owner', encryptionMode: mode,
        dataEncryptionKey: artifact.dataEncryptionKey, callerDataEncryptionKey: artifact.dataEncryptionKey,
        provenanceDataEncryptionKey: artifact.provenanceDataEncryptionKey ?? null, recipients: [],
      } };
      return path.startsWith('/v1/artifacts/') && artifact ? { status: 200, data: artifact } : { status: 404, data: {} };
    });
    let accessTakenAway = false;
    const preparing = createDeferred();
    const repeatPreparation = createDeferred();
    const allowPreparation = createDeferred();
    let reviewPrepareCount = 0;
    const findingPrepares: { body: unknown; signature: unknown }[] = [];
    const preparedFindings = new Map<string, ReviewCommentPreparedRecordV1>();
    const savedFindings: StoredReviewCommentV1[] = [];
    const handlers = new Map<string, RpcHandler>();
    const savedReplies: StoredReviewCommentV1[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      const path = new URL(String(url)).pathname;
      if (request.payer) {
        homePaths.push(`POST ${path}`);
        const signIn = answerOtherComputerSignIn(String(url), body, config);
        if (signIn) return signIn;
      }
      if (request.payer && path === `/v1/actions/${actionId}/execution-authorization`) {
        expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        const { envelope: outgoing, machineId: destination } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        expect(destination).toBe(machineId);
        const teamCredentialResourceId = projectExternalActionTeamQuotaEnvelopeResourceIdV1({ actionId, envelope: outgoing });
        return { status: 200, data: { ...rootAuthorization, binding: { ...rootAuthorization.binding,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(outgoing),
          admittedMachineRole: machineAdmission.role,
          ...(teamCredentialResourceId ? { teamCredentialResourceId } : {}),
          ...(outgoing.v === 2 ? { restrictedReviewStartCodec: true,
            ...(outgoing.machineRuntimeDemand ? { machineRuntimeDemand: outgoing.machineRuntimeDemand } : {}) } : {}),
        }, installationRecipient: {
          installationId: installation.installationId,
          installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(installation),
          installationXWingPublicKey: installationPublication.installationXWingPublicKey,
          accessClass: 'full',
        } } };
      }
      if (request.payer && path === `/v1/actions/${actionId}`) {
        const ownMachine = custodianAccountId === requesterId;
        const { envelope: outgoing, executionAuthorization } = ownMachine
          ? { envelope: ExternalActionRequestEnvelopeSchema.parse(body), executionAuthorization: undefined }
          : ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        // The Home issues the same-Account root at delivery, without the foreign-computer preflight.
        const dispatchedAuthorization = ownMachine
          ? { ...rootAuthorization, binding: { ...rootAuthorization.binding, requestId: outgoing.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(outgoing) } }
          : executionAuthorization;
        const response = parseExternalActionDaemonDispatchResult(await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!({
          actionId, envelope: outgoing, executionAuthorization: dispatchedAuthorization,
          principal: { accountId: requesterId, authority: 'present_user', authentication }, placement: { machineId, target },
        }, { authorization: ACTION_API_SERVER_ORIGIN, machineAdmission, signal: new AbortController().signal }));
        if (response?.kind !== 'response') {
          receiverStages.push(JSON.stringify(response) ?? 'unknown daemon response');
          return { status: 400, data: { error: 'invalid_request' } };
        }
        return { status: 200, data: response.prepared.response };
      }
      if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
      if (path === `/v1/actions/${actionId}/execution-authorization/verify`
        || (request.replayDetachedRound || request.signedCliRound)
          && path === `/v1/actions/${REVIEW_NEW_ROUND_ACTION_ID_V1}/execution-authorization/verify`
        || request.checkRunProofRequired && [EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_LIST_ACTION_ID_V1]
          .some(id => path === `/v1/actions/${id}/execution-authorization/verify`)) {
        homeVerifications[verificationPhase]++;
        if (request.rightWithdrawnBeforeStart || request.signedCliRound && accessTakenAway) {
          return { status: 403, data: { code: 'permission_denied' } };
        }
        const resolvedTarget = decodeExternalActionResolvedTargetV1(String(config?.headers?.[EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]));
        if (resolvedTarget?.kind === 'session' && resolvedTarget.sessionId === otherSessionId) {
          return { status: 403, data: { ok: false, code: 'issuer_target' } };
        }
        return { status: 200, data: { ok: true } };
      }
      if (path === `/v1/machines/${machineId}/admission/verify`) {
        expect(body).toMatchObject({ context: machineAdmission });
        const methods = [RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, ...(request.sessionChanges ? [RPC_METHODS.SCM_STATUS_SNAPSHOT] : []), ...(request.repeatReviewerFromRunRead ? [SESSION_RPC_METHODS.EXECUTION_RUN_GET] : [])];
        expect(methods.map(method => `${machineId}:${method}`)).toContain((body as { method: string }).method);
        return { status: 200, data: { v: 1, ok: true, receivingMachineAdmission: machineAdmission } };
      }
      if (path.startsWith('/v1/account/project-rows/')) return projectAccountRowsReadHttpResponse([], path, body);
      if (path === '/v1/reviews/comments/mutations/prepareBatch') {
        const signature = config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
        findingPrepares.push({ body, signature });
        if (!request.attachedEngine && !request.cancelReviewAt) return { status: 403, data: { error: 'review_comment_permission_denied' } };
        if (custodianAccountId === requesterId) expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        else expect(signature).toEqual(expect.any(String));
        const items = ReviewCommentMutationBatchRequestV1Schema.parse(body).items.map(item => {
          const prepare = ReviewCommentPrepareMutationRequestV1Schema.parse(item.input);
          const principal = ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(
            Buffer.from(item.principalHeader!, 'base64url').toString('utf8')));
          const reviewId = 'reviewId' in prepare.mutation.input ? String(prepare.mutation.input.reviewId) : '';
          if (request.isolatedReviewer !== 'role') expect(reviewId).toBe(deriveAdmittedDetachedReviewIdV1(authorization.binding));
          const roundOrdinal = request.isolatedReviewer === 'role' ? expect.any(Number) : 1;
          expect(artifacts.get(reviewId)?.reviewMetadata).toMatchObject({
            sourceKind: 'direct', currentRoundOrdinal: roundOrdinal, state: 'running',
          });
          expect(prepare.mutation).toMatchObject({ actionId: 'reviews.comments.create', input: { reviewId, appearance: expect.objectContaining({ roundOrdinal }) } });
          expect(principal.proof).toMatchObject({ machineId, installationId: installation.installationId });
          const change = deriveReviewCommentStructuralMutationV1({
            mutation: prepare.mutation, accountId: requesterId, actor: principal.actor, current: [],
            runtime: { now: Date.now, createId: prefix => `${prefix}-${randomBytes(8).toString('hex')}` },
          });
          const record = change.records[0]!;
          const receipt = record.structural.id;
          preparedFindings.set(receipt, record);
          return { ok: true, value: { ...change, v: 1, receipt, request: prepare, replayed: false } };
        });
        return { status: 200, data: { items } };
      }
      if (request.isolatedReviewer === 'role' && path === '/v1/reviews/comments/mutations/prepare') {
        const prepare = ReviewCommentPrepareMutationRequestV1Schema.parse(body);
        const principal = ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(Buffer.from(
          String(config?.headers?.[REVIEW_COMMENT_PRINCIPAL_HEADER_V1]), 'base64url').toString('utf8')));
        const change = deriveReviewCommentStructuralMutationV1({ mutation: prepare.mutation, accountId: requesterId,
          actor: principal.actor, current: savedFindings.map(({ structural }) => structural),
          runtime: { now: Date.now, createId: prefix => `${prefix}-${randomBytes(8).toString('hex')}` } });
        const receipt = `reply-${randomBytes(8).toString('hex')}`;
        for (const record of change.records) preparedFindings.set(`${receipt}:${record.structural.id}`, record);
        const parent = savedFindings.find(({ structural }) => 'parentCommentId' in prepare.mutation.input
          && structural.id === prepare.mutation.input.parentCommentId);
        const records = change.records.map(record => ({ ...record, ...(parent ? { previous: { structural: parent.structural,
          source: { v: 1, layout: 'canonical_v1', envelope: parent.sensitiveEnvelope } } } : {}) }));
        return { status: 200, data: { ...change, records, v: 1, receipt, request: prepare, replayed: false } };
      }
      if (request.isolatedReviewer === 'role' && path === '/v1/reviews/comments/mutations/commit') {
        const commit = ReviewCommentCommitMutationRequestV1Schema.parse(body);
        const comments = commit.records.map(record => StoredReviewCommentV1Schema.parse({ v: 1,
          structural: preparedFindings.get(`${commit.receipt}:${record.commentId}`)!.structural, sensitiveEnvelope: record.sensitiveEnvelope }));
        savedReplies.push(...comments);
        return { status: 200, data: { v: 1, comments, replayed: false, failed: [] } };
      }
      if (path === '/v1/reviews/comments/mutations/commitBatch' && (request.attachedEngine || request.cancelReviewAt)) {
        if (custodianAccountId === requesterId) expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        else expect(config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]).toEqual(expect.any(String));
        const items = ReviewCommentMutationBatchRequestV1Schema.parse(body).items.map(item => {
          const commit = ReviewCommentCommitMutationRequestV1Schema.parse(item.input);
          const prepared = preparedFindings.get(commit.receipt);
          if (!prepared) throw new Error('Review finding was not prepared');
          expect(commit.records).toHaveLength(1);
          const record = commit.records[0]!;
          expect(record.commentId).toBe(prepared.structural.id);
          const stored = StoredReviewCommentV1Schema.parse({
            v: 1, structural: prepared.structural, sensitiveEnvelope: record.sensitiveEnvelope,
          });
          savedFindings.push(stored);
          return { ok: true, value: { v: 1, comments: [stored], replayed: false, failed: [] } };
        });
        return { status: 200, data: { items } };
      }
      if (!path.startsWith('/v1/artifacts')) return { status: 404, data: {} };
      if (request.replayDuringPreparation && path === '/v1/artifacts') {
        reviewPrepareCount++;
        if (reviewPrepareCount === 1) preparing.resolve();
        else repeatPreparation.resolve();
        await allowPreparation.promise;
      }
      const mutation = readCarrierMutation(body);
      const id = String(mutation.id ?? path.split('/')[3]);
      const previous = artifacts.get(id);
      const accountId = artifactAccount(config?.headers);
      if (!accountId || previous && previous.ownerAccountId !== accountId) return { status: 404, data: {} };
      if (path === '/v1/artifacts' && previous) return { status: 200, data: { ...previous, success: true } };
      if (overlap && previous && (mutation.expectedHeaderVersion !== undefined && mutation.expectedHeaderVersion !== previous.headerVersion
        || mutation.expectedBodyVersion !== undefined && mutation.expectedBodyVersion !== previous.bodyVersion)) {
        return { status: 200, data: { success: false, error: 'version-mismatch',
          currentHeaderVersion: previous.headerVersion, currentBodyVersion: previous.bodyVersion } };
      }
      const version = (previous?.seq ?? 0) + 1;
      const writesHeader = mutation.header !== undefined;
      const writesBody = mutation.body !== undefined;
      const row = { ...previous, ...mutation, id, ownerAccountId: accountId, access: 'owner', encryptionMode: mode,
        publicAudience: 'none', seq: version, createdAt: 1, updatedAt: version,
        headerVersion: previous ? previous.headerVersion + Number(writesHeader) : 1,
        bodyVersion: previous ? previous.bodyVersion + Number(writesBody) : 1,
        provenance: writesBody ? mutation.provenance ?? null : previous?.provenance ?? null };
      artifacts.set(id, row);
      const metadata = mutation.reviewMetadata as { currentRoundOrdinal?: number; startedAt?: number } | undefined;
      if (overlap && metadata?.startedAt !== undefined) {
        // Both rounds reach Home before either press can start the Run. Home acknowledges
        // the first write first, then holds the second reply until the first press returns.
        if (metadata.currentRoundOrdinal === 2) {
          overlap.firstSaved.resolve();
          await overlap.secondSaved.promise;
        } else if (metadata.currentRoundOrdinal === 3) {
          overlap.secondSaved.resolve();
          await overlap.firstReplied.promise;
        }
      }
      return { status: 200, data: { ...row, success: true } };
    });
    if (nativeEngine) vi.spyOn(axios, 'request').mockImplementation(async config => {
      const path = new URL(String(config.url)).pathname;
      if (request.payer) homePaths.push(`${config.method} ${path}`);
      if (hasSharedPool && config.method?.toUpperCase() === 'POST' && path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
        const queryInput = TeamCredentialResourceDiscoverInputV1Schema.parse(config.data);
        const { application, applications } = queryInput;
        expect({ executionMachineId: queryInput.executionMachineId, resourceIds: queryInput.resourceIds, teamIds: queryInput.teamIds })
          .toEqual({ executionMachineId: machineId, resourceIds: [reviewPoolModel.resourceId], teamIds: [reviewPoolModel.teamId] });
        homePaths.push(JSON.stringify(applications ?? application));
        const applicationPages = (applications ?? (application ? [application] : [])).map(query => ({
          resources: !('kind' in query) && query.implementationIdentity.pluginId === 'happier.provider.cliproxyapi' && query.protocol === 'openai-responses' ? [{
            id: reviewPoolModel.resourceId, teamId: reviewPoolModel.teamId, resourceRevision: reviewPoolModel.expectedResourceRevision,
            displayName: null, sourceOwnerDisplayName: null, readiness: { kind: 'available' as const }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered' as const,
            sessionUsePolicy: 'personal_allowed' as const, connectedServiceSelections: [],
            sourcePresentation: { kind: 'connected_service' as const, service: reviewPoolService },
            providerModels: [{ selection: reviewPoolModel, descriptor: { id: reviewPoolModel.modelId, name: 'Review model' },
              application: query, sourceRevision: 'current-source', availability: 'available' as const }],
          }] : [], nextCursor: null,
        }));
        return { status: 200, data: { resources: applicationPages.flatMap(page => page.resources), applicationPages,
          nextCursor: null, failures: [] } };
      }
      if (path === '/v1/home/governance/get') {
        expect(config.data).toEqual({ projection: 'session_defaults' });
        expect(Object.entries(config.headers ?? {}).find(([name]) => name.toLowerCase() === 'authorization')?.[1])
          .toBe(`Bearer ${token}`);
        receiverStages.push('requester Home defaults returned');
        return { status: 200, data: { homeDefaults: null } };
      }
      throw new Error(`Unexpected detached Review Home request ${path}`);
    });

    const launched: string[] = [];
    const machineRequests: string[] = [];
    const outerRequestId = randomBytes(16).toString('hex');
    const reviewDiagnostics = request.cancelReviewAt ? vi.spyOn(logger, 'warnLocalFile') : undefined;
    let beforeCut: { state: string; runIds: string[] } | undefined;
    if (request.newRoundOf) {
      const startedBy = { serverId: homeId, accountId: request.newRoundOf.startedBy, machineId, installationId: installation.installationId };
      await retainExecutionRunState({ runId: retainedRunId, callId: 'call', sidechainId: 'side', sessionId: request.newRoundOf.sessionId ?? null,
        depth: 0, intent: 'review', backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Review',
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'succeeded',
        startedAtMs: 1, finishedAtMs: 2, intentInput: { reviewRound: { reviewId: 'finished-review', roundOrdinal: 1 } },
        requesterWorkAttributionV1: startedBy }, undefined, startedBy);
    }
    const attachedSessionId = request.attachedEngine ? sessionId : null;
    const useSessionRegistrar = restrictedAttachedReview && !request.stopAttached && !request.twoReviewers;
    let registeredRuns: ExecutionRunHostBridge | undefined;
    const parent = attachedSessionId ? createMutableApiSessionClientFixture({
      sessionId: attachedSessionId, serverBinding: { serverId: homeId, serverUrl: homeUrl },
      ...(useSessionRegistrar ? { overrides: {
        getServerIdentityId: () => homeId,
        setExecutionRunWorkerUpdateSource: source => {
          if (source instanceof ExecutionRunHostBridge) registeredRuns = source;
        },
      } } : {}),
      metadata: createTestMetadata({ path: cwd, machineId, work: { sessionRolesV1: snapshotSessionRolesAtSpawnV1({
        leadSessionId: attachedSessionId, roles: resolveRolesSnapshotV1({}),
      }) } }),
    }) : undefined;
    const ownReviewPorts = parent && !restrictedAttachedReview ? {
      execute: createCliReviewCommentActionExecutorFromCredentials({
        credentials, resolvePrincipalSigningContext: () => resolveCliReviewCommentPrincipalSigningContext(machineId),
      }),
      reviewRecords: createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
        createCredentialedAccountArtifactStore(credentials, { serverIdentityId: homeId }))),
    } : { execute: async () => { throw new Error('Review findings must use the guest’s admitted ports'); } };
    const parentTranscript: unknown[] = [];
    const executionRuns = nativeEngine ? new ExecutionRunHostBridge({
      parentProvider: 'codex', cwd, machineId, runtimeAccountId: parent ? requesterId : custodianAccountId,
      sendAcp: async (_provider, message) => { if (emptyPool) parentTranscript.push(message); },
      ...(parent ? {
        resolveRunReportPolicy: async () => ({ preset: 'important' as const }),
        sessionInteractionHost: {
          session: parent, machineId, readOwnerAccountCredentials: async () => restrictedAttachedReview ? null : credentials,
          permissionHandler: new ProviderEnforcedPermissionHandler(parent, { logPrefix: '[Attached Review fixture]' }),
          readAppliedChildSelection: () => ({ status: 'applied' as const,
            backendTarget: { kind: 'builtInAgent' as const, agentId: 'codex' as const },
            ...(inheritsSession ? sessionChoice : { modelId: null, connectedServices: null }),
          }),
        },
      } : {}),
      reviewComments: createReviewRunCommentService({ cwd, scope: { workspace: { machineId, path: cwd } },
        ...ownReviewPorts,
      }),
      resolveExecutionRunProfileCatalog: async () => acquireExecutionRunRuntimeSnapshot({ sessionId: attachedSessionId, machineId }),
    }) : undefined;
    const runRpc = executionRuns ? new RpcHandlerManager({
      scopePrefix: machineId, localMachineId: machineId, encryptionMode: mode,
      authorizeRequest: request => authorizeMachineRpcRequest(request, {
        machineId, resolveHomeServerIdentityId: async () => homeId, resolveCustodianAccountId: async () => custodianAccountId,
        resolveInstallationId: () => installation.installationId,
        verifyMachineAdmission: ({ onFailure, ...admission }) => readMachineRpcAdmissionCurrent({
          ...admission, privateKey: installationPrivateKey, daemonToken: installed.token, serverHttpBaseUrl: homeUrl,
        }, onFailure),
      }),
      ...(request.encrypted ? { encryptionKey: randomBytes(32), encryptionVariant: 'dataKey' as const } : {}),
    }) : undefined;
    if (executionRuns && runRpc) {
      onTestFinished(() => executionRuns.dispose());
      onTestFailed(() => { console.warn('Detached Review receiver', { machineRequests, receiverStages }); });
      const start = executionRuns.start.bind(executionRuns);
      vi.spyOn(executionRuns, 'start').mockImplementation(async (...args) => {
        receiverStages.push('Run owner entered');
        try { return await start(...args); }
        catch (error) { receiverStages.push(`Run owner refused: ${String(error)}`); throw error; }
        finally { receiverStages.push('Run owner settled'); }
      });
      registerExecutionRunActionRpcHandlers(runRpc, { defaultSessionId: null, machineId, serverId: homeId,
        runtimeAccountId: custodianAccountId,
        executor: createExecutionRunRpcActionExecutor({ manager: executionRuns,
          context: {
            sessionId: null, cwd, machineId, serverId: homeId, serverUrl: homeUrl, runtimeAccountId: custodianAccountId,
            resolveProjectLaunchContext: async context => {
              receiverStages.push('Run requester context resolved');
              const signal = context.signal;
              const requester = readRunRequesterAuthorization({
                callerInputAuthorization: context.callerInputAuthorization, localActionContext: context,
              });
              const bootstrap = context.requesterSessionBootstrap;
              if (!signal || !requester && !bootstrap) return null;
              return {
                ingress: { signal, callerInputAuthorization: requester },
                ...(bootstrap ? { requester: { bootstrap, isCurrent: bootstrap.isCurrent } } : {}),
                isCurrent: () => !signal.aborted,
                resolveRuntime: async () => { throw new Error('The substituted vendor must not launch native Project work'); },
              };
            },
          },
          policy: resolveExecutionRunPolicy({ defaults: {
            boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null,
          } }), isExecutionRunsEnabled: () => true }),
      });
      registerDaemonContributionRegistryProjectionHandler(runRpc);
      const registry = createTestGitScmBackendRegistry();
      registerScmHandlers(runRpc, cwd, { machineId, registry, actionExecutor: createActionExecutor({
        actionAutomations: createEmptyActionAutomationPort(custodianAccountId),
        scmActionExecute: input => executeScmActionOperation({
          ...input, actionContext: input.context, workingDirectory: cwd,
          ...(request.sessionChanges ? { authorizeSession: async (reviewedSession: string) => reviewedSession === sessionId } : {}),
          accessPolicy: { kind: 'restrictedRoots', roots: [cwd] }, registry,
        }),
      }) });
      const capabilities = createCapabilitiesService({
        capabilities: [executionRunsCapability],
        checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
        buildContext: async () => { throw new Error('Review Start needs only passive Run capabilities'); },
      });
      runRpc.registerHandler(RPC_METHODS.CAPABILITIES_DESCRIBE, async () => capabilities.describe());
    }
    const sessionRpc = parent && executionRuns
      ? new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId, encryptionMode: 'plain' })
      : undefined;
    let hostRpc = sessionRpc;
    let restartSessionHost: (() => void) | undefined;
    let admitReviewerNativeLaunch: (() => Promise<void>) | undefined;
    if (sessionRpc && executionRuns) {
      if (useSessionRegistrar && parent) {
        const retainedAgent = runtimeFixture.registry.agentRuntimesByAgentId.get('codex')?.sessionRunnerFactoryBinding;
        const processFact = await readProcessIdentityByPid(process.pid);
        if (!retainedAgent || processFact?.processStartTimeMs === undefined) throw new Error('Missing fixture runner');
        // Only the OS command line is synthetic. The authority file and daemon snapshot transport are real.
        const command = `${process.execPath} ${process.cwd()}/src/index.ts`;
        const runner = { pid: process.pid, processStartTimeMs: processFact.processStartTimeMs,
          processCommandHash: hashProcessCommand(command), snapshotIdentity: `path:${process.cwd()}` };
        vi.spyOn(processIdentityReader, 'readProcessIdentityByPid').mockResolvedValue({ ...processFact, command });
        const snapshots = createRunnerExecutionRunSnapshots({ controller: runtimeFixture.controller });
        const trackedSession = { trackingKey: mintSessionTrackingKey(), happySessionId: sessionId,
          pid: process.pid, startedBy: 'daemon' as const,
          ...(request.isolatedReviewer ? { scopedSessionRequester: {
            homeServerIdentityId: homeId,
            start: { ...authorization, binding: { ...authorization.binding, restrictedTarget: true as const } },
            attribution: { serverId: homeId, accountId: requesterId, machineId, installationId: installation.installationId },
          } } : {}) };
        const controlToken = randomBytes(32).toString('base64url');
        const control = createDaemonControlApp({
          getChildren: () => [trackedSession], stopSession: async () => ({ status: 'not_found' as const }),
          spawnSession: async () => { throw new Error('Review admission cannot start another Session'); },
          requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken, machineId,
          verifyRunMaterializeToken: token => token === deriveConnectedServiceRunMaterializeToken(controlToken),
          startingWorkers: createStartingMachinePoolWorkers({ machineId: () => machineId, readPressure: () => 'unreported' }),
        });
        await control.listen({ host: '127.0.0.1', port: 0 });
        onTestFinished(() => control.close());
        const controlAddress = control.server.address();
        if (!controlAddress || typeof controlAddress === 'string') throw new Error('Missing daemon control address');
        await writeDaemonStateFixture(homeDir, homeId, { pid: process.pid, httpPort: controlAddress.port, controlToken, machineId });
        const service = createServer(async (incoming, response) => {
          const chunks: Buffer[] = [];
          for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
          try {
            const operation = AgentRuntimeDaemonServiceRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString()));
            const context = { sessionId, runner, retainedAgent, trackedSession,
              invocationContext: { cwd, environment: {}, providerBindingActive: false }, isCurrent: async () => true };
            const result = await snapshots.dispatch(operation, context);
            if (request.isolatedReviewer && result.ok && result.result.kind === 'execution_run.snapshot'
              && operation.operation.kind === 'execution_run.snapshot.acquire_v1' && operation.operation.backendTarget) {
              const { snapshotId } = result.result;
              admitReviewerNativeLaunch = async () => {
                const held = snapshots.read(snapshotId, context);
                if (!held) throw new Error('Review launch did not retain an executable snapshot');
                const origin = { serverIdentityId: homeId, machineId };
                const identity = createRunnerIsolationIdentity({
                  signal: held.runnerEnded.signal, serverId: homeId, serverBaseUrl: homeUrl, machineId, sessionId,
                  credentials: installed, custodianAccountId, tracked: trackedSession, origin,
                  nativeRequester: held.nativeRequester, readOrigin: async () => origin,
                  isCurrent: () => snapshots.read(snapshotId, context) === held, releaseRuntime: async () => {},
                });
                const admission = await admitAgentIsolationLaunchForHost({ cwd,
                  agentNativeLaunch: true, agentLaunchKind: 'managedService', context: {
                    resolveRequesterIdentity: identity.resolve,
                    read: () => ({
                      enabled: true, status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' },
                      workspaceRoots: [cwd], localTransport: { agentUid: 1001 },
                      launch: { managedHappierBinaryPath: '/opt/happier/current/happier',
                        runtimeHome: '/var/lib/happier-agent/runtime', selectedEnvironmentKeys: [], selectedMaterials: [] },
                    }),
                  },
                });
                expect(admission?.snapshot.enabled).toBe(true);
                expect(await identity.resolve()).toMatchObject({
                  kind: 'isolated', separationRequired: true, requester: { accountId: requesterId, machineId },
                });
              };
            }
            response.end(JSON.stringify(result));
          } catch (error) {
            response.end(JSON.stringify({ ok: false, error: projectRunnerDaemonPluginServicesFailure(error, 'dispatch') }));
          }
        });
        service.listen(0, '127.0.0.1');
        await once(service, 'listening');
        onTestFinished(() => new Promise<void>(resolve => service.close(() => resolve())));
        const address = service.address();
        if (!address || typeof address === 'string') throw new Error('Missing daemon service address');
        const publicReleaseRing = configuration.publicReleaseRing;
        const path = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir: homeDir, publicReleaseRing });
        await publishAgentRuntimeDaemonServiceAuthority({ path, happyHomeDir: homeDir, publicReleaseRing,
          sessionId, runner, retainedAgent, httpPort: address.port, capability: randomBytes(32).toString('base64url') });
        process.env[HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY] = path;

        const unexpectedSessionWrite = async (): Promise<never> => { throw new Error('Unexpected parent Session input'); };
        const permissionHandler = new ProviderEnforcedPermissionHandler(parent, { logPrefix: '[Attached Review fixture]' });
        const openSessionHost = (rpc: RpcHandlerManager) => registerSessionClientRuntimeHandlers({
          rpcHandlerManager: rpc, token: installed.token, runtimePrincipalAccountId: requesterId,
          serverId: homeId, serverUrl: homeUrl, localMachineId: machineId, sessionId, session: parent,
          metadata: parent.getMetadataSnapshot(), metadataPath: cwd, getSessionMetadata: parent.getMetadataSnapshot,
          readOwnerAccountCredentials: async () => null,
          sessionRuntimeControls: {
            readPermissionHandler: () => permissionHandler,
            // The awake native Session reports its applied model through this runtime boundary.
            readAppliedChildSelection: () => ({ status: 'applied', modelId: 'fixture', connectedServices: null,
              backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            }),
          },
          enqueueSessionUserMessage: unexpectedSessionWrite, enqueueUserTextMessageCommitted: unexpectedSessionWrite,
          enqueueAgentMessageCommitted: parent.enqueueAgentMessageCommitted,
          enqueueVoiceAgentTranscriptTurnCommitted: unexpectedSessionWrite,
          sendAgentMessageEphemeral: () => {},
          getTranscriptQueryContext: () => ({ encryptionMode: 'e2ee', encryptionKey: new Uint8Array(32), encryptionVariant: 'dataKey' }),
          persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
        });
        let registration = openSessionHost(sessionRpc);
        restartSessionHost = () => {
          registration.dispose();
          // The daemon forgets what it lent to the ended host. Its retained Runs stay on disk.
          retirePendingRunHandoversForHost(sessionId, process.pid);
          hostRpc = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId, encryptionMode: 'plain' });
          registration = openSessionHost(hostRpc);
          relaySessionStart = packet => hostRpc!.handleRequest(packet, undefined, 'authenticated_home_socket');
        };
        onTestFinished(() => registration.dispose());
      } else {
        registerExecutionRunActionRpcHandlers(sessionRpc, {
          defaultSessionId: sessionId, machineId, serverId: homeId,
          runtimeAccountId: restrictedAttachedReview ? undefined : requesterId,
          executor: createExecutionRunRpcActionExecutor({ manager: executionRuns,
            context: { sessionId, cwd, machineId, serverId: homeId,
              // Match the scoped Session created by the App: the host has the guest as
              // its principal, but the installed Account supplies its transport bearer.
              ...(restrictedAttachedReview ? { guestSessionRequesterAccountId: requesterId } : { runtimeAccountId: requesterId }),
              readHomeServerIdentityId: () => homeId,
              readRequesterWorkAttributionV1: async () => restrictedAttachedReview ? null
                : { serverId: homeId, accountId: requesterId, machineId, installationId: installation.installationId } },
            policy: resolveExecutionRunPolicy({ defaults: {
              boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null,
            } }), isExecutionRunsEnabled: () => true }),
        });
      }
      enableLocalSessionRpcCalls();
      const daemonBirth = await captureProcessBirthWitness(process.pid);
      expect(daemonBirth).not.toBeNull();
      const retire = await registerLocalSessionRpcTarget({
        sessionId, credentialToken: restrictedAttachedReview ? installed.token : token, readTrustedCaller: async () => daemonBirth,
        ...(restrictedAttachedReview ? { rpcCalls: false, admittedStarts: { reviewAccountId: requesterId } } as const
          : request.encrypted ? { rpcCalls: false, admittedStarts: true } as const : {}),
        handleRequest: (rpcRequest, context) => {
          receivedReviewAdmission = context;
          return hostRpc!.handleRequest(rpcRequest, undefined, 'local_session_channel', context);
        },
        cancelRequest: requestId => hostRpc!.cancelTransportRequest(requestId),
        keepStopReason: () => { throw new Error('No Stop requested'); },
        readLiveWork: async () => ({ session: 'settled', input: 'settled' }),
      });
      onTestFinished(retire);
      relaySessionStart = packet => sessionRpc.handleRequest(packet, undefined, 'authenticated_home_socket');
    }
    const settleWorkflows: Array<() => Promise<void>> = [];
    let settledArtifactId: string | undefined;
    let repeated: Promise<unknown> | undefined;
    let reviewerWorkflow: ReturnType<typeof WorkflowRunStartRequestV1Schema.parse> | undefined;
    const createNativeExecutor = (admitted?: RequesterAccountActionContext) => {
          if (request.encrypted && !request.signedCliRound) expect(admitted).toBeUndefined();
          const executor = createCliActionExecutorFromCredentials({ // Restricted daemon ports use the installed Account; ordinary
          // requester executors use the opened requester credentials.
          credentials: admitted?.credentials ?? installed,
            serverId: homeId, serverApiUrl: homeUrl, serverIdentityId: homeId, machineId,
            externalActionMachineRequestPrivateKey: installationPrivateKey,
            externalActionMachineInstallationId: installation.installationId,
            ...(admitted ? { savedSecretOperationContext: admitted.savedSecretOperationContext,
            actionsSettingsProvider: createSnapshotActionSettingsProvider(
              () => admitted.accountSettingsContext ? admitted.savedSecretOperationContext.readSnapshot()
                : createWithheldRequesterAccountSettings(admitted.credentials, admitted.accountEncryptionCurrentness.settingsVersion ?? 0),
              admitted.savedSecretOperationContext) } : {
              actionsSettingsProvider: { getActionsSettings: () => createWithheldRequesterAccountSettings(installed, 1).settings.actionsSettingsV1,
                getAccountSettings: () => createWithheldRequesterAccountSettings(installed, 1).settings },
            }),
            pluginActionExecutionOwner: 'current_process',
            machineActionDirectTargetTransport: { machineId, invoke: async (method, input, options) => {
              machineRequests.push(method);
              if (!runRpc) throw new Error(`Unexpected Machine request ${method}`);
              const cancelOuter = () => {
                if (beforeCut) return;
                const currentArtifact = [...artifacts.values()][0];
                if (!currentArtifact) throw new Error('Review has no durable round at the cancellation cut');
                const metadata = currentArtifact.reviewMetadata as { state?: string } | undefined;
                if (request.transportDisconnected) runRpc.cancelTransportRequests();
                else runRpc.cancelTransportRequest(outerRequestId);
                if (request.repeatWhileEnding) repeated = dispatchOnSocket(randomBytes(16).toString('hex'));
                beforeCut = { state: metadata?.state ?? 'missing', runIds: executionRuns?.listPublic().map(run => run.runId) ?? [] };
              };
              if (request.cancelReviewAt === 'readiness' && artifacts.size > 0
                && method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) cancelOuter();
              // An encrypted start asks nothing more between its round and its Run.
              if (request.cancelReviewAt === 'readiness' && request.encrypted && method === SESSION_RPC_METHODS.EXECUTION_RUN_START) cancelOuter();
              if (request.hostStopped && beforeCut) throw new Error('Machine went offline');
              // This daemon transport carries the verified root as receiving ingress
              // and the Run's admitted start key in its private local context.
              const callerInputAuthorization = options?.localActionContext?.externalActionExecutionAuthorization;
              if (request.replayFinishedProjectReview && method === SESSION_RPC_METHODS.EXECUTION_RUN_START) {
                expect(callerInputAuthorization?.requesterAccountProjection).toBeDefined();
              }
              const answer = await runRpc.invokeLocal(method, input,
                request.replayFinishedProjectReview && callerInputAuthorization
                  ? { ...options, rpcContext: { ...options?.rpcContext, callerInputAuthorization,
                    machineAdmission, verifyMachineAdmissionCurrent: async () => true } }
                  : options);
              if ((request.cancelReviewAt === 'started' || request.cancelReviewAt === 'answer lost') && method === SESSION_RPC_METHODS.EXECUTION_RUN_START) cancelOuter();
              if (request.cancelReviewAt === 'answer lost' && method === SESSION_RPC_METHODS.EXECUTION_RUN_START) throw createSocketRpcAbortError();
              receiverStages.push(`${method} returned`);
              return answer;
            } },
            // The daemon's Workflow coordinator is the process boundary this Review hands off to.
            workflowAction: async invocation => {
              if (invocation.actionId !== 'workflow.run.start') return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
              const workflow = WorkflowRunStartRequestV1Schema.parse(invocation.input);
              const runId = workflow.runId!;
              reviewerWorkflow = workflow;
              const existing = launched.includes(runId);
              launched.push(runId);
              if (!existing && request.encrypted) settleWorkflows.push(async () => {
                const reviewRound = ReviewRoundBindingV1Schema.parse(workflow.inputs?.reviewRound);
                // Workflow persistence serializes the admitted authorization. Host-private Symbols
                // cannot carry Review custody across the later consumer's reopen boundary.
                const authorization = WorkflowAcceptedAuthorizationV1Schema.parse(JSON.parse(JSON.stringify({
                  admittedPermissionCeiling: 'default',
                  principal: { kind: 'host' },
                  externalActionExecutionAuthorization: invocation.context.externalActionExecutionAuthorization,
                })));
                const context = buildWorkflowActionContext({ runId, authorization });
                expect(context.runtimeAccountId).toBe(requesterId);
                verificationPhase = 'replay';
                const services = await executor.resolveReviewServices?.(context);
                expect(services?.records).toBeDefined();
                if (!services?.records) throw new Error('Admitted Workflow Review records unavailable');
                expect((await services.records.read(reviewRound.reviewId))?.rounds[0]).toMatchObject({
                  state: 'running', runs: [{ kind: 'workflow', runId }],
                });
                expect(await readWith(reviewRound.reviewId, credentials)).toMatchObject({ artifactId: reviewRound.reviewId });
                await expect(readWith(reviewRound.reviewId, installed)).rejects.toThrow();
                // Apply a terminal cancellation through the actual start binding and record port.
                // The Workflow process boundary supplies no reviewer or replacement Artifact result.
                await services.records.settle({ ...reviewRound, outcome: 'cancelled', finishedAt: Date.now(),
                  runs: [{ kind: 'workflow', runId }] });
                expect((await services.records.read(reviewRound.reviewId))?.rounds[0]).toMatchObject({
                  state: 'cancelled', runs: [{ kind: 'workflow', runId }],
                });
                settledArtifactId = reviewRound.reviewId;
              });
              return WorkflowRunStartResultV1Schema.parse({ admission: existing ? 'existing' : 'created', run: {
                id: runId, sourceArtifactId: null, ownerAccountId: requesterId, visibleTeamId: null,
                origin: { kind: 'direct', originSessionId: sessionId }, state: 'running', revision: 1, machineId,
                workflowCustodyState: 'pending', originDeliveryAckRevision: null, attentionSeenFailureAt: null,
                failureUnseen: false, invocationAttentionRequired: false, attentionRequired: false, finishedAt: null,
                availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true,
                  inspectExecution: true, disabledReasons: [] },
                createdAt: '2026-12-15T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z' } });
            } });
          return { ...executor, execute: async (...[id, input, context]: Parameters<typeof executor.execute>) => {
            verificationPhase = 'fresh';
            const prepared = request.prepared ? await executor.prepare(id, input, context) : undefined;
            const started = !prepared ? await executor.execute(id, input, context)
              : prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
            if (request.checkOtherTarget && context) {
              verificationPhase = 'otherTarget';
              const services = await executor.resolveReviewServices?.({
                ...context, externalActionTarget: { kind: 'session', sessionId: otherSessionId },
              });
              expect(services?.records).toBeUndefined();
            }
            verificationPhase = 'ingress';
            if (context) await request.afterStart?.(executor.execute, context);
            return started;
          } };
    };
    const transportReceiver = request.cancelReviewAt && runRpc
      ? runRpc : { registerHandler: (method: string, handler: RpcHandler) => { handlers.set(method, handler); } };
    registerExternalActionRpcHandler(transportReceiver, {
      receivingCustody: testAccountActionCustody,
      currentServerId: homeId, currentServerHttpBaseUrl: homeUrl,
      machineId, resolveAccountId: async () => custodianAccountId,
      ...(request.restricted || request.restrictedInstallation ? { resolveRestrictedMachineScope: () => ({ v: 1 as const, homeId, machineId,
        installationId: installation.installationId }) } : nativeEngine
        ? { resolveRestrictedMachineScope: () => undefined } : {}),
      resolveInstallationId: () => installation.installationId,
      externalActionMachineRequestPrivateKey: installationPrivateKey,
      verifyExecutionAuthorization: current => verifyExternalActionExecutionAuthorizationCurrent({ ...current,
        privateKey: installationPrivateKey, installationId: installation.installationId, serverHttpBaseUrl: homeUrl }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: request.encrypted ? installed : credentials }),
      // This computer keeps the start of a Session it runs for somebody else.
      ...(keptSessionKey ? { openRetainedSession: async (kept, keptSessionId) =>
        kept.accountId === requesterId && keptSessionId === sessionId ? { stoppedByPerson: false,
          material: { mode: 'e2ee' as const, dataEncryptionKey: keptSessionKey.slice() },
          directory: cwd, readProjectWorkspace: async () => ({ rows: { workspaceRefs: [] }, resolution: { kind: 'none' as const } }) } : undefined } : {}),
      executor: request.restricted || request.restrictedInstallation || request.encrypted || nativeEngine && custodianAccountId === requesterId
        ? createNativeExecutor() : createActionExecutor(createUnavailableActionTransportDeps()),
      prepareRequesterAccountContext: preparation => prepareInstalledRequesterAccountActionContext({ ...preparation,
        ...(emptyPool && custodianAccountId === requesterId ? {
          ownCredentials: installed, resolveAuthenticatedOwnAccountId: async () => custodianAccountId,
        } : {}),
        purpose: { kind: 'external_action' }, machineId, serverId: homeId, serverHttpBaseUrl: homeUrl,
        ...(request.signedCliRound && keptSessionKey ? { targetResolution: {
          keepsRequesterSession: async id => id === sessionId && preparation.authorization.binding.accountId === requesterId,
        } } : {}),
        isRetainedCustodyCurrent: async () => !(request.hostStopped && beforeCut),
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }),
        createExecutor: createNativeExecutor,
        }) });
    reviewTurn = turn;
    if (emptyPool) {
      const { ApiClient } = await import('@/api/api');
      const { resolveConnectedServiceAuthForSpawn } = await import('@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn');
      const { createExecutionRunConnectedServicesBridge } = await import('@/daemon/connectedServices/runs/executionRunMaterialization');
      const { getResolvedContributionRegistry } = await import('@/plugins/projection/registry/builtIn/snapshot');
      const api = await ApiClient.create(credentials);
      const bridge = createExecutionRunConnectedServicesBridge({
        resolveAuthForSpawn: ({ activateQualifiedPurposeBindings, ...input }) => resolveConnectedServiceAuthForSpawn({
          ...input, api, credentials, baseDir: cwd, activeServerDir: cwd,
          activateQualifiedPurposeBindings: snapshot => activateQualifiedPurposeBindings(snapshot),
        }),
        captureRunnerIdentity: () => ({ identity: {}, parentSessionId: sessionId, isCurrent: () => true }),
        acquireAgentPurposeContributions: async () => ({
          contributions: getResolvedContributionRegistry(),
          isCurrent: () => true, release: async () => {},
        }),
        registerRunTargets: () => { throw new Error('The empty pool must not register a Run target'); },
        unregisterRunTargets: () => {},
        resolveRunMaterializedRoot: () => null,
        createAdoptedRootCleanup: () => null,
        purposeBindingOwner: { activatePurposeBindings: () => { throw new Error('The empty pool has no credential to open'); } },
        requestAuthRegistry: { activate: () => { throw new Error('The empty pool has no credential to open'); }, retire: () => {} },
        resolveRequestAuthHttpPort: () => 0,
        createRedactionLease: () => ({ add: () => {}, close: () => {} }),
        clearTerminalCleanupReceipt: async () => {},
      });
      // Keep the receiver's admission and runner error mapping, replacing the daemon HTTP wire.
      materializeReviewPool = async (input, options) => {
        const response = await bridge.materialize({ ...input, activationId: randomBytes(16).toString('hex') }, options?.signal);
        if (response.ok) throw new Error('The empty pool must not materialize');
        return response;
      };
      onTestFinished(() => { materializeReviewPool = undefined; });
    }
    if (request.payer) {
      const execution = await dispatchOriginalAccountAction({
        actionId, input: plainEnvelope.input, target, requestId: plainEnvelope.requestId,
        credentials: { ...credentials, credentialProvenance: 'stored_session' },
        serverHttpBaseUrl: homeUrl, serverIdentityId: homeId,
        invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user' },
      });
      expect(execution, JSON.stringify({ execution, receiverStages, machineRequests, homePaths })).toMatchObject({
        ok: true, result: { results: [{ ok: true, result: { runId: expect.any(String) } }] },
      });
      const opened = executionRuns?.listPublic().map(run => executionRuns.get(run.runId));
      expect(opened).toMatchObject([{ sessionId }]);
      if (custodianAccountId !== requesterId) {
        expect(opened).toMatchObject([{ requesterWorkAttributionV1: { accountId: requesterId } }]);
      }
      const choice = opened?.[0]?.launch;
      if (inheritsSession) {
        expect(choice).toMatchObject({
          selectionSource: 'inherited', modelId: sessionChoice.modelId,
          connectedServicesSelection: sessionChoice.connectedServices,
        });
        expect(choice?.teamCredentialModel).toBeUndefined();
      } else if (usesSharedPool) {
        expect(choice).toMatchObject({ modelId: reviewPoolModel.modelId, teamCredentialModel: reviewPoolModel });
        expect(choice?.connectedServicesSelection).toBeFalsy();
      } else if (emptyPool) {
        expect(choice).toMatchObject({ connectedServicesSelection: reviewPoolSelection });
        const run = opened?.[0];
        if (!run || !sessionRpc || !executionRuns) throw new Error('Expected the attached Review Run');
        await executionRuns.waitForTerminal(run.runId);
        const observed = await sessionRpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: run.runId }, {
          verifiedPeerAuthority: 'present_user',
          admissionResult: { ok: true, localSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } },
        });
        expect(observed, JSON.stringify({ observed, homePaths })).toMatchObject({ run: {
          status: 'failed', startedByAccountId: requesterId,
          resolvedSelection: { connectedServices: reviewPoolSelection },
          error: { code: 'no_eligible_member', inputDispatch: 'not_attempted' },
        } });
        // At the Session RPC boundary, Home has admitted this other Account to read the transcript.
        const collaboratorRead = await sessionRpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: run.runId }, {
          rpcContext: { callerAuthority: 'present_user', callerInputAuthorization: {
            ...authorization, binding: { ...authorization.binding, accountId: collaboratorAccountId },
          } },
        });
        expect(collaboratorRead).toMatchObject({ run: { error: { code: 'no_eligible_member' } } });
        expect.soft(JSON.stringify(observed)).not.toContain('Review pool');
        expect.soft(JSON.stringify(collaboratorRead)).not.toContain('Review pool');
        expect(JSON.stringify(parentTranscript)).toContain('no_eligible_member');
        expect.soft(JSON.stringify(parentTranscript)).not.toContain('Review pool');

        const { runCompiledActionCliCommand } = await import('@/cli/actions/executeCommand');
        const { findCompiledActionCliCommandAsync } = await import('@/cli/actions/compiledCommands');
        const { runWithServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
        const { captureConsoleText } = await import('@/testkit/logger/captureOutput');
        const argv = ['session', 'run', 'get', sessionId, run.runId];
        const command = await findCompiledActionCliCommandAsync(argv);
        if (!command) throw new Error('Expected the compiled Run read command');
        const renderRun = async (viewer: string, runRead: unknown) => {
          const output = captureConsoleText();
          try {
            await runWithServerHttpBaseUrl(homeUrl, () => runCompiledActionCliCommand({
              argv, command, deps: {
                readCredentialsFn: async () => ({ token: tokenFor(viewer), encryption: null }),
                hasSessionMcpContextFn: () => false,
                createExecutorFn: () => ({
                  execute: async () => ({ ok: true, result: runRead }),
                  resolveSessionTarget: async () => ({ ok: true, sessionId }),
                }),
              },
            }));
            return output.text();
          } finally {
            output.restore();
          }
        };
        expect(await renderRun(requesterId, observed))
          .toContain('The pool “Review pool” has no account that can be used. Add or reconnect an account in it, then try again.');
        const collaboratorText = await renderRun(collaboratorAccountId, collaboratorRead);
        expect(collaboratorText).toContain('no_eligible_member');
        expect(collaboratorText).toContain('This pool has no account that can be used. Add or reconnect an account in it, then try again.');
        expect(collaboratorText).not.toContain('Review pool');
        expect(collaboratorText).not.toContain('Collaborator pool');
        expect(findingPrepares).toHaveLength(0);
      } else {
        expect(choice).toMatchObject({ connectedServicesSelection: reviewSignInSelection });
        expect(choice?.teamCredentialModel).toBeUndefined();
      }
      turn?.resolve();
      return { execution, launched, artifacts, openedSessionReads, machineRequests, runs: [],
        runOmissions: [], reviewInstructions: [], runOwnerEntered: true, homeVerifications, findingPrepares };
    }
    const dispatch = { actionId, envelope,
      executionAuthorization: request.forgedAdmission ? { ...authorization, requesterHttpProjection: {
        accountId: requesterId, serverId: homeId, serverIdentityId: homeId, admittedSessionId: sessionId } } : authorization,
      principal: { accountId: requesterId, authority: request.agentSession ? 'account_automation' : 'present_user',
        authentication, ...(request.agentSession ? { sessionActionOrigin } : {}) },
      placement: { machineId, target },
    };
    /** The guest presses Start review once more. Everything here is what their own device sends. */
    const startAgain = async (requestId: string) => {
      if (!material?.contentRoot || envelope.v !== 2) throw new Error('Only an encrypted guest starts another Review here');
      const nextBinding = { ...binding, requestId };
      const nextMaterial = { type: 'dataKey' as const, machineKey: randomBytes(32) };
      const nextEnvelope = ExternalActionRequestEnvelopeSchema.parse(sealExternalActionRequestV2({
        writePolicy: admitAccountWritePolicy(currentness), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        binding: nextBinding, material: nextMaterial, input: plainEnvelope.input, randomBytes }));
      if (nextEnvelope.v !== 2) throw new Error('Expected a sealed request');
      const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(nextEnvelope);
      const nextInvocation = projectExternalActionRequesterInvocationV1({ actionId, target,
        account: { accountId: requesterId, serverId: homeId },
        context: { actionCaller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
        requesterPolicy: { requestId, input: plainEnvelope.input, settings: settings.actionsSettingsV1, settingsVersion: 1 } });
      if (!nextInvocation || 'ok' in nextInvocation) throw new Error('Requester invocation could not be projected');
      const nextAuthorization = sealManagedControllerActionCodecV1({
        authorization: { v: 1, token: requestId, binding: { ...rootAuthorization.binding, requestId, requestEnvelopeDigest,
          restrictedTarget: true, restrictedReviewStartCodec: true, admittedMachineRole: 'manage' } },
        material: nextMaterial, invocation: nextInvocation,
        restrictedReviewBirth: await sealRestrictedReviewBirthV1({ accountId: requesterId, homeId,
          contentRoot: material.contentRoot, dataKey: randomBytes(32), currentness, randomBytes }),
        runSignIns: { defaultsByAgentTargetKey: {}, accounts: [{ account: reviewSignInAccount, content: {
          kind: 'connectedService' as const, authenticationModeId: 'oauth', credentialRevision: `csr_${'a'.repeat(22)}`,
          payload: { v: 1 as const, values: { accessToken: 'guest-fixture-sign-in' } } } }] },
        reviewRoles: { changes: { status: 'ready' as const, overrides: { reviewer: requesterReviewer } },
          own: { status: 'ready' as const, entries: [] }, leftOut: [] },
        ...recipient, randomBytes,
        executorKeyPin: { machineId, ...computeMachineInstallationKeyFingerprintsV1({ installationMlDsa65PublicKey: installationKey,
          installationXWingPublicKey: recipient.installationXWing.publicKey }) },
      });
      const answer = parseExternalActionDaemonDispatchResult(await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!({
        ...dispatch, envelope: nextEnvelope, executionAuthorization: nextAuthorization,
      }, { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal, machineAdmission }));
      const nextResponse = answer?.kind === 'response' ? answer.prepared.response : null;
      return { reviewId: deriveAdmittedDetachedReviewIdV1(nextAuthorization.binding),
        execution: nextResponse?.v === 2 ? openExternalActionResponseV2({ envelope: nextResponse, request: nextEnvelope,
          binding: { ...nextBinding, requestEnvelopeDigest }, material: nextMaterial }) : answer };
    };
    const dispatchOnSocket = (requestId: string) => runRpc!.handleRequest({
      method: `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
      requestId, callerAuthority: 'present_user', authorization: ACTION_API_SERVER_ORIGIN, machineAdmission, params: dispatch,
    }, undefined, 'authenticated_home_socket');
    const dispatchReview = (requestId: string, signal = new AbortController().signal): Promise<unknown> => request.cancelReviewAt && runRpc
      ? dispatchOnSocket(requestId)
      : Promise.resolve(handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!(dispatch, { authorization: ACTION_API_SERVER_ORIGIN,
        ...(nativeEngine && (request.encrypted || request.restrictedInstallation)
          ? { signal, machineAdmission } : {}),
      }));
    const openReply = (raw: unknown) => {
      const result = parseExternalActionDaemonDispatchResult(raw);
      const response = result?.kind === 'response' ? result.prepared.response : null;
      return response?.v === 2 && material && envelope.v === 2 ? openExternalActionResponseV2({ envelope: response, request: envelope,
        binding: { ...binding, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
        material: invocationMaterial! })
        : response?.v === 1 ? response.execution : raw;
    };
    const firstCaller = new AbortController();
    const first = dispatchReview(outerRequestId, firstCaller.signal);
    let second: Promise<unknown> | undefined;
    if (request.replayDuringPreparation) {
      await Promise.race([preparing.promise, first.then(() => {
        throw new Error('The first Review did not reach its held Home write');
      })]);
      second = dispatchReview(randomBytes(16).toString('hex'));
      await Promise.race([repeatPreparation.promise, new Promise(resolve => setTimeout(resolve, 750))]);
      if (request.replayDuringPreparation === 'left') firstCaller.abort();
      allowPreparation.resolve();
    }
    const raw = await first;
    if (second) {
      const repeat = openReply(await second);
      expect(repeat, JSON.stringify(repeat)).toMatchObject({ ok: true, result: { reviewRound: { roundOrdinal: 1 } } });
      if (request.replayDuringPreparation === 'waiting') {
        expect(openReply(raw)).toEqual(repeat);
        expect(reviewPrepareCount).toBe(1);
      }
      expect(artifacts.size).toBe(1);
      expect(executionRuns!.listPublic()).toHaveLength(1);
    }
    receiverStages.push('signed action returned');
    if (request.replayFinishedProjectReview) {
      const [run] = executionRuns!.listPublic();
      expect(run, JSON.stringify(openReply(raw))).toBeDefined();
      await executionRuns!.waitForTerminal(run!.runId);
    }
    if (request.replayAfterLostReply) {
      // The first caller never saw its result. Resend the same Action envelope using a fresh transport ID.
      const early = request.cancelReviewAt === 'readiness' ? openReply(await repeated!) : undefined;
      const [run] = executionRuns!.listPublic();
      const [reviewId] = artifacts.keys();
      const [workflowId] = launched;
      expect(reviewId).toBeTypeOf('string');
      expect(request.twoReviewers ? workflowId : run?.runId).toBeTypeOf('string');
      const replay = early ?? openReply(await (repeated ?? dispatchReview(randomBytes(16).toString('hex'))));
      expect(artifacts.size).toBe(1);
      if (request.twoReviewers) expect(new Set(launched)).toEqual(new Set([workflowId]));
      else expect(executionRuns!.listPublic().map(run => run.runId)).toEqual([run!.runId]);
      expect(replay).toMatchObject({ ok: true, result: { reviewRound: { reviewId, roundOrdinal: 1 },
        ...(request.twoReviewers ? {} : { results: [{ ok: true, result: { runId: run!.runId } }] }),
      } });
    }
    // A caller that left gets no Review; the one that asked again does.
    const execution = openReply(request.replayDuringPreparation === 'left' ? await second : raw);
    if (request.encrypted && artifacts.size && !request.cancelReviewAt) expect(execution, JSON.stringify(execution)).toMatchObject({ ok: true });
    for (const settle of settleWorkflows) await settle();
    if (request.encrypted && artifacts.size) {
      const id = [...artifacts.keys()][0]!;
      const requesterArtifact = await readWith(id, credentials);
      expect(requesterArtifact).toMatchObject({ artifactId: id });
      expect(typeof requesterArtifact?.body).toBe('string');
      const body = ReviewArtifactBodyV1Schema.parse(JSON.parse(String(requesterArtifact?.body)));
      if (!nativeEngine) {
        expect(settledArtifactId).toBe(id);
        expect(body.rounds[0]).toMatchObject({ state: 'cancelled' });
      }
      expect(artifacts.get(id)?.dataEncryptionKey).toBe(restrictedReviewBirth?.dataEncryptionKey);
      await expect(readWith(id, installed)).rejects.toThrow();
    }
    if (request.twoReviewers) {
      expect(execution, JSON.stringify({ execution, receiverStages, machineRequests })).toMatchObject({ ok: true });
      const source = reviewerWorkflow?.source;
      if (source?.kind !== 'inline') throw new Error('Review did not hand off an inline Workflow');
      const leaves = source.definition.blocks.flatMap(block => block.kind === 'parallel'
        ? block.branches.flatMap(branch => branch.blocks.filter(leaf => leaf.kind === 'action' && leaf.actionId === 'review.start'))
        : []);
      expect(leaves).toMatchObject([reviewSignInSelection, secondReviewSignInSelection].map(selection => ({
        kind: 'action', input: {
          target: { kind: 'literal', value: { kind: 'detached' } },
          permissionMode: { kind: 'literal', value: 'read_only' },
          reviewers: { kind: 'literal', value: [{ kind: 'engine', connectedServices: selection }] },
        },
      })));
      expect(new Set(leaves.map(({ id }) => id)).size).toBe(2);
    }
    const receiverRunManager = executionRuns;
    let captureReviewer: ReturnType<typeof createExecutionRunConnectedServicesRunnerIdentityCapture> | undefined;
    if (request.attachedEngine && !request.twoReviewers) {
      const reviewId = deriveAdmittedDetachedReviewIdV1(authorization.binding);
      expect(execution, JSON.stringify({ execution, receiverStages, machineRequests })).toMatchObject({
        ok: true, result: { results: [{ ok: true, result: { runId: expect.any(String) } }] },
      });
      expect(artifacts.has(reviewId)).toBe(true);
      const executionRuns = useSessionRegistrar ? registeredRuns : receiverRunManager;
      const run = executionRuns?.listPublic()[0];
      if (!run || !executionRuns || !turn) throw new Error('Expected the attached Review Run');
      expect(executionRuns.get(run.runId)?.sessionId).toBe(sessionId);
      if (useSessionRegistrar) {
        expect(executionRuns.get(run.runId)?.intentInput).toMatchObject({
          scmReviewScope: { status: 'supported', selectedPaths: ['change.txt'] },
        });
      }
      // Null refuses every program of the Run. The guest's own Session supplies the identity its reviewer runs under.
      if (!request.restrictedInstallation) expect(executionRuns.get(run.runId)?.nativeRequester).toBeUndefined();
      if (restrictedAttachedReview) {
        expect(reviewRuntimeOptions).toEqual(expect.arrayContaining([expect.objectContaining({ workspaceWrites: 'deny' })]));
        if (!receivedReviewAdmission) throw new Error('Review admission did not cross the daemon channel');
        const routeReview = { sessionId, token: installed.token, method: SESSION_RPC_METHODS.EXECUTION_RUN_START,
          request: { intent: 'review' }, localActionContext: receivedReviewAdmission };
        expect(resolveLocalSessionRpcRoute(routeReview)).not.toBeNull();
        expect(resolveLocalSessionRpcRoute({ ...routeReview, method: SESSION_RPC_METHODS.EXECUTION_RUN_GET })).toBeNull();
        expect(resolveLocalSessionRpcRoute({ ...routeReview, method: SESSION_RPC_METHODS.EXECUTION_RUN_WAIT })).toBeNull();
        expect(resolveLocalSessionRpcRoute({ ...routeReview, request: { intent: 'delegate' } })).toBeNull();
        expect(resolveLocalSessionRpcRoute({ ...routeReview, localActionContext: {
          ...receivedReviewAdmission, admittedSessionRunStarter: { sessionId, accountId: 'other-guest' },
        } })).toBeNull();
        expect(resolveLocalSessionRpcRoute({ ...routeReview, localActionContext: {
          ...receivedReviewAdmission, admittedSessionRunStarter: { sessionId: otherSessionId, accountId: requesterId },
        } })).toBeNull();
        const processIdentity = await readProcessIdentityByPid(process.pid);
        const tracked = { trackingKey: mintSessionTrackingKey(), happySessionId: sessionId, pid: process.pid,
          sessionRunnerPid: process.pid, processStartTimeMs: processIdentity?.processStartTimeMs, startedBy: 'daemon' as const,
          scopedSessionRequester: { homeServerIdentityId: homeId, start: authorization,
            attribution: { serverId: homeId, accountId: requesterId, machineId, installationId: installation.installationId } } };
        const capture = createExecutionRunConnectedServicesRunnerIdentityCapture({ machineId, serverId: homeId,
          externalActionAccountId: custodianAccountId, trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
          isCurrent: () => true, getApiMachineForSessions: () => null });
        captureReviewer = capture;
        const runner = { runId: run.runId, runnerPid: process.pid, expectedParentSessionId: sessionId };
        if (useSessionRegistrar) {
          const options = reviewRuntimeOptions[0];
          if (!options) throw new Error('Review launch did not reach the reviewer runtime');
          const selection = await resolveExecutionRunConnectedServicesSelection({
            runId: run.runId, backendId: 'codex', backendSourceKind: 'built_in', agentCatalogEntry: null,
            contributions: options.engineRegistry?.contributions, connectedServices: options.connectedServices,
            launchAuthority: options.launchAuthority,
          });
          const preparation = await capture(runner);
          if (!selection || !preparation || !('identity' in preparation)) throw new Error('Expected the Review launch selection');
          const signIns = preparation.lentConnectedAccounts?.(selection.bindings);
          if (!signIns?.ok) throw new Error('The reviewer could not open its selected sign-in');
          const account = signIns.accounts.get('happier.agent.codex/openai-codex');
          const accessToken = account?.content.payload.values.accessToken;
          if (typeof accessToken !== 'string') throw new Error('The selected sign-in had no access token');
          if (request.isolatedReviewer) {
            if (!admitReviewerNativeLaunch) throw new Error('Review launch did not reach native admission');
            await admitReviewerNativeLaunch();
          }
          const vendor = createServer((incoming, response) => {
            response.statusCode = incoming.method === 'POST' && incoming.url === '/v1/responses'
              && incoming.headers.authorization === 'Bearer guest-fixture-sign-in' ? 200 : 403;
            response.end('{}');
          });
          vendor.listen(0, '127.0.0.1');
          await once(vendor, 'listening');
          try {
            const address = vendor.address();
            if (!address || typeof address === 'string') throw new Error('Missing stand-in vendor address');
            const reply = await vendorFetch(`http://127.0.0.1:${address.port}/v1/responses`, {
              method: 'POST', headers: { authorization: `Bearer ${accessToken}` },
            });
            await reply.arrayBuffer();
            expect(reply.status).toBe(200);
          } finally {
            await new Promise<void>(resolve => vendor.close(() => resolve()));
          }
        }
        for (const preparation of [await capture(runner), await capture(runner)]) {
          if (!preparation || !('identity' in preparation)) throw new Error('Review runner unavailable');
          expect(preparation.lentConnectedAccounts?.(reviewSignInSelection)).toMatchObject({
            ok: true, accounts: new Map([['happier.agent.codex/openai-codex', {
              account: reviewSignInAccount, content: { payload: { values: { accessToken: 'guest-fixture-sign-in' } } },
            }]]),
          });
          expect(preparation.lentConnectedAccounts?.({ v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'owner-choice' },
          } })).toMatchObject({ ok: false, code: 'connected_account_not_lent' });
        }
        await expect(capture({ ...runner, runId: retainedRunId })).resolves.toBeNull();
        onTestFinished(() => retirePendingRunHandoversForHost(sessionId, process.pid));
        if (!request.stopAttached && request.isolatedReviewer !== 'role') {
          // Keep the retained Run and Session while dropping the daemon's process-local handoff.
          retirePendingRunHandoversForHost(sessionId, process.pid);
          const reopened = await capture(runner);
          if (!reopened || !('identity' in reopened)) throw new Error('Retained Review runner unavailable');
          expect(reopened.lentConnectedAccounts?.(reviewSignInSelection)).toMatchObject({
            ok: false, code: 'connected_account_not_lent',
          });
        }
      }
      let expectGuestSessionSignIn: ((runId: string) => Promise<void>) | undefined;
      if (request.encrypted && !request.restrictedInstallation && !request.sessionChanges && custodianAccountId !== requesterId) {
        const processIdentity = await readProcessIdentityByPid(process.pid);
        const tracked = { trackingKey: mintSessionTrackingKey(), happySessionId: sessionId, pid: process.pid,
          sessionRunnerPid: process.pid, processStartTimeMs: processIdentity?.processStartTimeMs, startedBy: 'daemon' as const,
          // The encrypted guest's Session started under scoped custody on this Full computer.
          scopedSessionRequester: { homeServerIdentityId: homeId,
            start: { ...authorization, binding: { ...authorization.binding, restrictedTarget: true as const } },
            attribution: { serverId: homeId, accountId: requesterId, machineId, installationId: installation.installationId } },
          lentConnectedAccounts: new Map([['happier.agent.codex/openai-codex', { account: reviewSignInAccount, content: {
            kind: 'connectedService' as const, authenticationModeId: 'oauth', credentialRevision: `csr_${'b'.repeat(22)}`,
            payload: { v: 1 as const, values: { accessToken: 'guest-session-fixture-sign-in' } },
          } }]]),
        };
        const capture = createExecutionRunConnectedServicesRunnerIdentityCapture({ machineId, serverId: homeId,
          externalActionAccountId: custodianAccountId, trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
          isCurrent: () => true, getApiMachineForSessions: () => null });
        expectGuestSessionSignIn = async runId => {
          const preparation = await capture({ runId, runnerPid: process.pid, expectedParentSessionId: sessionId });
          if (!preparation || !('identity' in preparation)) throw new Error('Review runner unavailable');
          expect(preparation.lentAccountsOwnMachine).toBe(false);
          expect(await preparation.lentConnectedAccounts?.(reviewSignInSelectionFor('owner-choice')))
            .toMatchObject({ ok: false, code: 'connected_account_not_lent' });
          expect.soft(await preparation.lentConnectedAccounts?.(reviewSignInSelection), `guest sign-in for Run ${runId}`).toMatchObject({
            ok: true, accounts: new Map([['happier.agent.codex/openai-codex', {
              account: reviewSignInAccount, content: { payload: { values: { accessToken: 'guest-session-fixture-sign-in' } } },
            }]]),
          });
        };
        await expectGuestSessionSignIn(run.runId);
      }
      if (!sessionRpc) throw new Error('Expected the guest’s Session RPC');
      if (request.stopAttached) {
        const stopped = await sessionRpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: run.runId }, {
          verifiedPeerAuthority: 'present_user',
          admissionResult: { ok: true, localSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } },
        });
        expect(stopped).toMatchObject({ ok: true });
      }
      turn.resolve();
      await executionRuns.waitForTerminal(run.runId);
      const settled = executionRuns.get(run.runId);
      expect(settled?.status, JSON.stringify(settled?.error)).toBe(request.stopAttached ? 'cancelled' : 'succeeded');
      if (!request.stopAttached) {
        expect(savedFindings).toEqual([
          expect.objectContaining({ structural: expect.objectContaining({ reviewId, runId: run.runId }),
            sensitiveEnvelope: expect.objectContaining({ t: request.encrypted ? 'encrypted' : 'plain' }) }),
        ]);
        expect(findingPrepares).toHaveLength(1);
      }
      if (request.isolatedReviewer === 'role') {
        // The App sends a guest's follow-up as an ordinary call of their Session. Home admits the caller as its owner.
        // Input of this step: the press and the person's words. The Review, its sign-in, key and Role come from the start above.
        const act = (runId: string, action: string, input: unknown, by: 'owner' | 'other person' | 'automation' = 'owner') => hostRpc!.handleRequest({
          method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_ACTION}`, requestId: randomBytes(16).toString('hex'),
          callerAuthority: by === 'automation' ? 'account_automation' : 'present_user',
          authorization: { kind: 'session.write', sessionId, ...(by === 'other person' ? {} : { authority: 'sessionOwner' as const }) },
          params: { runId, actionId: action, input },
        }, undefined, 'authenticated_home_socket');
        /** The daemon reads the sign-in this Run may open, from what the first start of its Review lent. */
        const expectLentSignIn = async (runId: string) => {
          expect(reviewRuntimeOptions.at(-1)).toMatchObject({ runId, connectedServices: reviewSignInSelection });
          const reviewer = await captureReviewer!({ runId, runnerPid: process.pid, expectedParentSessionId: sessionId });
          if (!reviewer || !('identity' in reviewer)) throw new Error('Review runner unavailable');
          expect(reviewer.lentConnectedAccounts?.(reviewSignInSelection)).toMatchObject({
            ok: true, accounts: new Map([['happier.agent.codex/openai-codex', { account: reviewSignInAccount }]]) });
          expect(reviewer.lentConnectedAccounts?.({ v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'owner-choice' },
          } })).toMatchObject({ ok: false, code: 'connected_account_not_lent' });
        };
        const followUp = await act(run.runId, 'review.follow_up',
          { findingIds: ['guest-finding'], messageMarkdown: 'Where is it checked?' });
        expect(followUp, JSON.stringify(followUp)).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
        const finish = async (answer: unknown) => {
          const { runId } = (answer as { result: { runId: string } }).result;
          await registeredRuns!.waitForTerminal(runId);
          const done = registeredRuns!.get(runId);
          expect(done?.status, JSON.stringify(done?.error)).toBe('succeeded');
          expect(done?.requesterWorkAttributionV1?.accountId).toBe(requesterId);
          return runId;
        };
        const followUpRunId = await finish(followUp);
        // The answer comes from the reviewer that wrote the findings, under its own sign-in.
        await expectLentSignIn(run.runId);
        const answered = registeredRuns!.get(followUpRunId);
        expect(answered?.error, JSON.stringify(answered?.error)).toBeUndefined();
        expect(savedReplies).toMatchObject([{ structural: { reviewId, author: { kind: 'executionRun', runId: run.runId } } }]);
        // A reviewer that answered a question stays ready for more, so its round is over when its record says so.
        const roundIsStored = (id: string, roundOrdinal: number) => vi.waitFor(() => {
          expect(artifacts.get(id)?.reviewMetadata).toMatchObject({ currentRoundOrdinal: roundOrdinal, state: 'completed' });
        }, { timeout: 5_000 });

        /** The reviewer answers after its start was returned, as a real one does. */
        const whileReviewing = async <T>(start: () => Promise<T>): Promise<T> => {
          const reading = createDeferred();
          onTestFinished(() => reading.resolve());
          reviewTurn = reading;
          const started = await start();
          reading.resolve();
          return started;
        };

        // Input: the press. The finished Run (its Role, conversation and admission) is what the start above left in this host.
        const nextRound = await whileReviewing(() => act(run.runId, 'review.new_round', { fresh: true }));
        expect(nextRound, JSON.stringify(nextRound)).toMatchObject({ ok: true, result: { reviewRound: { reviewId, roundOrdinal: 2 } } });
        const nextRunId = (nextRound as { result: { runId: string } }).result.runId;
        await expectLentSignIn(nextRunId);
        if (request.planStepsGuidance !== undefined) {
          for (const id of [run.runId, nextRunId]) {
            expect(reviewRuntimeOptions.find(options => options.runId === id)?.accountSettings)
              .toMatchObject({ codingPromptBehaviorV1: { planStepsGuidance: request.planStepsGuidance } });
          }
        }
        // The round keeps to the sign-ins of its Review, as the first start decided.
        expect([run.runId, nextRunId].map(id => registeredRuns!.get(id)?.attachedReviewUsesRunSignIns)).toEqual([true, true]);
        await roundIsStored(reviewId, 2);
        expect(savedFindings.at(-1)).toMatchObject({ structural: { reviewId, runId: nextRunId } });

        // Nobody else goes on with this Review, and its guest only while Home still lets them use the computer.
        const runsBefore = registeredRuns!.listPublic().length;
        const question = { findingIds: ['guest-finding'], messageMarkdown: 'Where is it checked?' };
        for (const by of ['other person', 'automation'] as const) {
          for (const [action, input] of [['review.follow_up', question], ['review.new_round', { fresh: true }]] as const) {
            expect(await act(run.runId, action, input, by), `${action} by ${by}`).toMatchObject({ ok: false });
          }
        }
        accessTakenAway = true;
        expect(await act(run.runId, 'review.follow_up', question)).toMatchObject({ ok: false });
        expect(await act(run.runId, 'review.new_round', { fresh: true })).toMatchObject({ ok: false });
        accessTakenAway = false;
        expect(registeredRuns!.listPublic()).toHaveLength(runsBefore);

        // The computer's Session host is restarted: nothing the first Review lent is left in memory.
        // Input: the restart and the question. The Run comes from the record the ended host wrote to disk.
        restartSessionHost!();
        const afterRestart = await act(run.runId, 'review.follow_up', { findingIds: ['guest-finding'], messageMarkdown: 'And now?' });
        expect(afterRestart).toMatchObject({ ok: false, errorCode: 'review_record_unavailable' });

        // Input: a second start, as the App signs it, with its own sign-in, key and Role. The Session, the computer and
        // the stored first Review stay as the steps above left them. Two reviewers are a Workflow: their Run is
        // followed from Home's start to the settled Review in externalActionExecutionAuthorization.sqlite.composed.
        const secondReview = await whileReviewing(() => startAgain('second-review-request'));
        expect(secondReview.execution, JSON.stringify(secondReview.execution)).toMatchObject({
          ok: true, result: { results: [{ ok: true, result: { runId: expect.any(String) } }] } });
        const secondRun = registeredRuns!.listPublic().find(candidate => candidate.runId !== run.runId
          && candidate.runId !== nextRunId && candidate.status === 'running') ?? registeredRuns!.listPublic()[0]!;
        await registeredRuns!.waitForTerminal(secondRun.runId);
        expect(registeredRuns!.get(secondRun.runId)?.status).toBe('succeeded');
        expect(savedFindings.at(-1)).toMatchObject({ structural: { reviewId: secondReview.reviewId } });
        const secondFollowUp = await act(secondRun.runId, 'review.follow_up',
          { findingIds: ['guest-finding'], messageMarkdown: 'Where is it checked?' });
        expect(secondFollowUp, JSON.stringify(secondFollowUp)).toMatchObject({ ok: true });
        await finish(secondFollowUp);
        const secondRound = await whileReviewing(() => act(secondRun.runId, 'review.new_round', { fresh: true }));
        expect(secondRound, JSON.stringify(secondRound)).toMatchObject({ ok: true,
          result: { reviewRound: { reviewId: secondReview.reviewId, roundOrdinal: 2 } } });
        await roundIsStored(secondReview.reviewId, 2);
      }
      expect(await readWith(reviewId, credentials)).toMatchObject({ artifactId: reviewId });
      if (enforcePlainAccounts && custodianAccountId !== requesterId) {
        expect(await readWith(reviewId, installed)).toBeNull();
      }
      if (restrictedAttachedReview && request.stopAttached) {
        const reviewHost = { runId: run.runId, reviewId, sessionId, hostPid: process.pid, requesterAccountId: requesterId };
        expect(Boolean(readPendingRunReviewSignIns(reviewHost)?.signIns)).toBe(true);
        await deleteRetainedExecutionRunHistory(run.runId);
        expect(Boolean(readPendingRunReviewSignIns(reviewHost))).toBe(false);
      }
      if (request.signedCliRound) {
        const record = await readRetainedExecutionRunRecord(run.runId);
        expect(record, 'the completed first round on disk').toMatchObject({
          state: { sessionId, intent: 'review', intentInput: { reviewRound: { reviewId, roundOrdinal: 1 } } },
          requesterWorkAttributionV1: { accountId: requesterId },
        });
        expect(record?.executionAuthorizationToken, 'the first round’s admission').toBeDefined();
        const press = async (choice: {
          runId?: string; sessionId?: string; reviewId?: string; accountId?: string; agent?: true;
        } = {}) => {
          const requestedRunId = choice.runId ?? run.runId;
          const requestedSessionId = choice.sessionId ?? sessionId;
          const requestedReviewId = choice.reviewId ?? reviewId;
          const accountId = choice.accountId ?? requesterId;
          const requestId = randomBytes(16).toString('hex');
          const authentication = { kind: request.accountRoundSignIn ? 'account' as const : 'terminal' as const, tokenEpoch: 7 };
          const origin = choice.agent ? { ...sessionActionOrigin, requestId } : undefined;
          const nextBinding = { ...binding, actionId: REVIEW_NEW_ROUND_ACTION_ID_V1, accountId, requestId, authentication };
          const input = { runId: requestedRunId, sessionId: requestedSessionId, fresh: true,
            ...(!request.encrypted ? { continuedReviewId: requestedReviewId } : {}) };
          const invocation = projectExternalActionRequesterInvocationV1({
            actionId: nextBinding.actionId, target, account: { accountId, serverId: homeId }, authentication,
            context: origin ? { actionCaller: origin.caller, surface: 'agent', authority: 'account_automation',
              defaultSessionId: sessionId, callerPermissionMode: 'default' }
              : { actionCaller: { kind: 'host' }, surface: 'cli', authority: 'present_user' },
            requesterPolicy: { requestId, input, settings: settings.actionsSettingsV1, settingsVersion: 1,
              settingsWithheld: request.encrypted === true },
          });
          if (!invocation || 'ok' in invocation) throw new Error('Requester invocation could not be projected');
          const nextMaterial = { type: 'dataKey' as const, machineKey: randomBytes(32) };
          const outgoing = request.encrypted ? sealExternalActionRequestV2({
            writePolicy: admitAccountWritePolicy(currentness), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            binding: nextBinding, material: nextMaterial, input, randomBytes,
          }) : { v: 1 as const, requestId, target, input };
          const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(outgoing);
          const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId, binding: {
            ...rootAuthorization.binding, ...nextBinding, requestEnvelopeDigest, admittedMachineRole: machineAdmission.role,
            ...(request.encrypted && !origin ? { fullRequesterStart: true } : {}),
            ...(origin ? { sessionActionOrigin: origin,
              sessionActionSource: { machineId, installationId: installation.installationId } } : {}),
          } });
          const nextAuthorization = sealExternalActionRequesterAccountContextV1({
            authorization: root,
            credentials: await encodeRequesterCredentials({ token: createOtherComputerSignInToken(accountId, machineId), encryption: null }),
            ...(request.encrypted ? { transportMaterial: nextMaterial } : {}),
            ...(request.encrypted && !origin && reviewKey && restrictedReviewBirth ? {
              reviewRunKey: { discussionId: requestedReviewId, reviewDataKey: encodeBase64(reviewKey),
                dataEncryptionKey: restrictedReviewBirth.dataEncryptionKey },
            } : {}),
            purpose: { kind: 'external_action' }, ...recipient, randomBytes, invocation,
          });
          const result = parseExternalActionDaemonDispatchResult(await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!({
            actionId: nextBinding.actionId, envelope: outgoing, executionAuthorization: nextAuthorization,
            principal: { accountId, authentication, authority: request.accountRoundSignIn && !origin ? 'present_user' : 'account_automation',
              ...(origin ? { sessionActionOrigin: origin } : {}) },
            placement: { machineId, target },
          }, { authorization: ACTION_API_SERVER_ORIGIN, machineAdmission: { ...machineAdmission, actorAccountId: accountId },
            signal: new AbortController().signal }));
          if (result?.kind === 'invalid_request') return { ok: false as const, errorCode: result.errorCode };
          const reply = result?.kind === 'response' ? result.prepared.response : undefined;
          if (!reply) throw new Error(`Expected the signed CLI Action reply (${result?.kind ?? 'unknown'})`);
          return reply.v === 2 && outgoing.v === 2 ? openExternalActionResponseV2({ envelope: reply, request: outgoing,
            binding: { ...nextBinding, requestEnvelopeDigest }, material: nextMaterial }) : reply.v === 1 ? reply.execution : undefined;
        };
        reviewReturnsFinding = false;
        const nextTurn = createDeferred();
        onTestFinished(() => nextTurn.resolve());
        reviewTurn = nextTurn;
        const answer = await press();
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, result: { reviewRound: { reviewId, roundOrdinal: 2 } } });
        if (!answer?.ok) throw new Error('Expected a new Review round');
        const next = ReviewNativeNewRoundResultV1Schema.parse(answer.result);
        nextTurn.resolve();
        await executionRuns.waitForTerminal(next.runId);
        if (request.planStepsGuidance !== undefined) {
          expect(reviewRuntimeOptions.find(options => options.runId === next.runId)?.accountSettings)
            .toMatchObject({ codingPromptBehaviorV1: { planStepsGuidance: request.planStepsGuidance } });
        }
        const first = executionRuns.get(run.runId);
        const second = executionRuns.get(next.runId);
        expect(second?.status, JSON.stringify(second?.error)).toBe('succeeded');
        expect(second).toMatchObject({ sessionId, requesterWorkAttributionV1: { accountId: requesterId },
          launch: { connectedServicesSelection: first?.launch.connectedServicesSelection } });
        expect([first?.launch.modelId, second?.launch.modelId]).toEqual(['fixture-review-model', 'fixture-review-model']);
        await expectGuestSessionSignIn?.(next.runId);
        const artifact = await readWith(reviewId, credentials);
        const rounds = ReviewArtifactBodyV1Schema.parse(JSON.parse(String(artifact?.body))).rounds;
        expect(rounds.map(({ ordinal, runs }) => ({ ordinal, runs }))).toMatchObject([
          { ordinal: 1, runs: [{ kind: 'execution', runId: run.runId }] },
          { ordinal: 2, runs: [{ kind: 'execution', runId: next.runId }] },
        ]);

        if (!request.encrypted) {
          expect(await press({ reviewId: 'another-review' })).toMatchObject({ ok: false, errorCode: 'review_record_unavailable' });
          return;
        }
        const afterRound = executionRuns.listPublic().length;
        for (const [label, operand] of [
          ['another Account', { accountId: 'another-guest' }],
          ['another Session', { sessionId: otherSessionId }],
          ['another Review', { reviewId: 'another-review' }],
          ['another Run', { runId: 'another-run' }],
          ['an Agent caller', { agent: true }],
        ] as const) {
          expect(await press(operand), label).toMatchObject({ ok: false });
        }
        accessTakenAway = true;
        expect(await press(), 'withdrawn access').toMatchObject({ ok: false });
        accessTakenAway = false;
        expect(executionRuns.listPublic()).toHaveLength(afterRound);
      }
      if (!restrictedAttachedReview && !request.signedCliRound) {
        reviewReturnsFinding = false;
        const nextTurn = createDeferred();
        onTestFinished(() => nextTurn.resolve());
        reviewTurn = nextTurn;
        // The App's Session RPC carries the chosen settings and the source Run, without
        // the outer Action request ID. This is the unchanged-reviewer form.
        const press = (runId: string) => sessionRpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, {
          runId, actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
          input: request.replayNewRoundAfterLostReply || request.overlappingNewRound === 'continued' ? {} : { fresh: true },
        }, {
          verifiedPeerAuthority: 'present_user',
          localActionContext: { surface: 'ui', authority: 'present_user' },
          admissionResult: { ok: true, localSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } },
        });
        const reviewBefore = await readWith(reviewId, credentials);
        const firstCount = executionRuns.listPublic().length;
        const reviewerCount = reviewDeliveries;
        const deliver = (reachesSession: boolean) => reachesSession
          ? press(run.runId) : Promise.reject(new Error('Reply lost before delivery'));
        if (request.replayNewRoundAfterLostReply) {
          await expect(deliver(false)).rejects.toThrow('Reply lost before delivery');
          expect(await readWith(reviewId, credentials)).toEqual(reviewBefore);
          expect(executionRuns.listPublic()).toHaveLength(firstCount);
          expect(reviewDeliveries).toBe(reviewerCount);
        }
        if (overlap) overlappingReviewTurn = nextTurn;
        const firstReply = deliver(true);
        const secondReply = overlap && overlap.firstSaved.promise.then(() => deliver(true));
        if (overlap) void firstReply.then(() => overlap.firstReplied.resolve(), () => overlap.firstReplied.resolve());
        const [first, second] = await Promise.all([firstReply, secondReply]);
        const nextRun = ReviewNativeNewRoundResultV1Schema.parse(first);
        expect(nextRun.reviewRound).toEqual({ reviewId, roundOrdinal: 2 });
        expect(nextRun.runId).not.toBe(run.runId);
        expect(executionRuns.get(nextRun.runId)?.sessionId).toBe(sessionId);
        expect(executionRuns.get(nextRun.runId)?.requesterWorkAttributionV1?.accountId).toBe(requesterId);
        await expectGuestSessionSignIn?.(nextRun.runId);
        nextTurn.resolve();
        await executionRuns.waitForTerminal(nextRun.runId);
        expect(executionRuns.get(nextRun.runId)?.status).toBe('succeeded');
        const reopened = await readWith(reviewId, credentials);
        const body = ReviewArtifactBodyV1Schema.parse(JSON.parse(String(reopened?.body)));
        expect(body.rounds.map(round => round.runs)).toMatchObject([
          [{ kind: 'execution', runId: run.runId }], [{ kind: 'execution', runId: nextRun.runId }],
          ...(overlap ? [[]] : []),
        ]);
        if (overlap) {
          expect(executionRuns.listPublic()).toHaveLength(firstCount + 1);
          expect(reviewDeliveries).toBe(reviewerCount + 1);
          expect(body.rounds.map(round => ({ ordinal: round.ordinal, state: round.state }))).toEqual([
            { ordinal: 1, state: 'completed' }, { ordinal: 2, state: 'completed' }, { ordinal: 3, state: 'failed' },
          ]);
          expect(second).toMatchObject({ runId: nextRun.runId, reviewRound: nextRun.reviewRound });
        }
        if (request.replayNewRoundAfterLostReply) {
          // The first reply never got back to the App, so it still names the previous Run.
          const repeated = ReviewNativeNewRoundResultV1Schema.parse(await deliver(true));
          await executionRuns.waitForTerminal(repeated.runId);
          const reread = await readWith(reviewId, credentials);
          expect(ReviewArtifactBodyV1Schema.parse(JSON.parse(String(reread?.body))).rounds.map(round => round.ordinal))
            .toEqual([1, 2]);
          expect(executionRuns.listPublic()).toHaveLength(firstCount + 1);
          expect(reviewDeliveries).toBe(reviewerCount + 1);
          expect(repeated).toMatchObject({ runId: nextRun.runId, reviewRound: { reviewId, roundOrdinal: 2 } });

          const later = ReviewNativeNewRoundResultV1Schema.parse(await press(nextRun.runId));
          await executionRuns.waitForTerminal(later.runId);
          expect(later).toMatchObject({ reviewRound: { reviewId, roundOrdinal: 3 } });
          expect(executionRuns.listPublic()).toHaveLength(firstCount + 2);
          expect(reviewDeliveries).toBe(reviewerCount + 2);
        }
      }
    }
    if (request.useAppDefaultFolder) {
      expect(execution, JSON.stringify({ execution, receiverStages, machineRequests })).toMatchObject({
        ok: true, result: { results: [{ ok: true, result: { runId: expect.any(String) } }] },
      });
      const run = executionRuns?.listPublic()[0];
      expect(run && executionRuns?.get(run.runId)?.launch?.cwd).toBe(cwd);
    }
    const runOwnerEntered = receiverStages.includes('Run owner entered');
    const publicRuns = executionRuns?.listPublic() ?? [];
    const runs = publicRuns.map(run => ({
      runId: run.runId, requester: executionRuns?.get(run.runId)?.requesterWorkAttributionV1,
    }));
    const reviewRunManager = useSessionRegistrar ? registeredRuns : executionRuns;
    const reviewInstructions = reviewRunManager?.listPublic().map(({ runId }) => reviewRunManager.get(runId)?.instructions) ?? [];
    if (inspectRunner && turn && executionRuns && runs[0]) {
      const [{ runId }] = runs;
      const captureIdentity = createExecutionRunConnectedServicesRunnerIdentityCapture({
        machineId, serverId: homeId, externalActionAccountId: custodianAccountId, trackedSessionsByKey: new Map(),
        getApiMachineForSessions: () => ({
          captureExecutionRunRequester: executionRuns.captureRequester.bind(executionRuns),
        } as ApiMachineClient),
        isCurrent: () => true,
      });
      const runner = { runId, runnerPid: process.pid };
      try {
        const identity = await captureIdentity(runner);
        if (!identity || 'failureCause' in identity || !identity.lentConnectedAccounts) throw new Error('Review runner has no guest sign-in');
        expect(identity.lentConnectedAccounts(reviewSignInSelection)).toMatchObject({
          ok: true, accounts: new Map([['happier.agent.codex/openai-codex', {
            account: reviewSignInAccount, content: { payload: { values: { accessToken: 'guest-fixture-sign-in' } } },
          }]]),
        });
        expect(identity.lentConnectedAccounts({ v: 2, bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'owner-choice' },
        } })).toMatchObject({ ok: false, code: 'connected_account_not_lent' });
        await expect(captureIdentity({ ...runner, runId: retainedRunId })).resolves.toBeNull();
      } finally {
        turn.resolve();
      }
      await executionRuns.waitForTerminal(runId);
      await expect(captureIdentity(runner)).resolves.toBeNull();
      expect(executionRuns.get(runId)?.executionAuthorization).toBeUndefined();
      const settled = executionRuns.get(runId);
      expect(findingPrepares, JSON.stringify({ status: settled?.status, error: settled?.error,
        output: settled?.latestToolResult })).toHaveLength(1);
      const [item] = ReviewCommentMutationBatchRequestV1Schema.parse(findingPrepares[0]?.body).items;
      expect(item!.input).toMatchObject({ mutation: { actionId: 'reviews.comments.create', input: {
        reviewId: deriveAdmittedDetachedReviewIdV1(authorization.binding), runId,
      } } });
      const proof = ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(Buffer.from(item!.principalHeader!, 'base64url').toString('utf8')));
      expect(proof).toMatchObject({ actor: { kind: 'executionRun', runId }, proof: { machineId, installationId: installation.installationId } });
    }
    if (request.cancelReviewAt && executionRuns && turn) {
      expect(beforeCut, JSON.stringify({ execution, receiverStages, machineRequests })).toBeDefined();
      const diagnostics = reviewDiagnostics?.mock.calls
        .filter(([message]) => message === '[Action] Private failure diagnostic')
        .map(([, data]) => data);
      const reviewId = deriveAdmittedDetachedReviewIdV1(authorization.binding);
      const readRound = async () => {
        const artifact = await readWith(reviewId, credentials);
        const round = ReviewArtifactBodyV1Schema.parse(JSON.parse(String(artifact?.body))).rounds[0]!;
        return { state: round.state, runs: round.runs };
      };
      const reopened = await readRound();
      if (request.hostStopped || request.transportDisconnected) {
        expect({ beforeCut, runOwnerEntered, runs, reopened }).toMatchObject({
          beforeCut: { state: 'running', runIds: [] },
          runOwnerEntered: false, runs: [],
          reopened: { state: request.transportDisconnected ? 'cancelled' : 'running', runs: [] },
        });
      } else {
        const runId = runs[0]?.runId;
        expect(runId, JSON.stringify({ execution, diagnostics, receiverStages, reopened })).toBeTypeOf('string');
        const status = executionRuns.get(runId!)?.status;
        expect(executionRuns.get(runId!)?.requesterWorkAttributionV1?.accountId).toBe(requesterId);
        if (request.stopAfterCancel) {
          expect(await runRpc!.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, {
            rpcContext: { machineAdmission }, verifiedPeerAuthority: 'present_user',
          })).toMatchObject({ ok: true });
        }
        turn.resolve();
        await executionRuns.waitForTerminal(runId!);
        if (request.replayAfterLostReply) expect(reviewRuntimeOptions).toHaveLength(1);
        const eventual = await readRound();
        const answerLost = request.cancelReviewAt === 'answer lost';
        expect({ beforeCut, status, diagnostics, reopened, eventual }).toMatchObject({
          beforeCut: { state: 'running', runIds: request.cancelReviewAt === 'readiness' ? [] : [runId] },
          status: 'running',
          reopened: answerLost ? { state: 'failed', runs: [] } : { state: 'running', runs: [{ kind: 'execution', runId }] },
          eventual: { state: request.stopAfterCancel ? 'cancelled' : 'completed', runs: [{ kind: 'execution', runId }] },
        });
      }
      if (reviewReturnsFinding) expect(savedFindings).toHaveLength(1);
      // Only the requester's own record is written; the computer's owner holds nothing of it.
      expect([...artifacts.values()].map(artifact => artifact.ownerAccountId)).toEqual([requesterId]);
    }
    if (inspectPlainFindings && runs[0]) {
      turn?.resolve();
      await executionRuns?.waitForTerminal(runs[0].runId);
    }
    if (request.replayDetachedRound) {
      const first = runs[0];
      if (!executionRuns || !first) throw new Error('Expected the original detached Review');
      const reviewRound = executionRuns.get(first.runId)?.intentInput as { reviewRound?: { reviewId: string } } | undefined;
      const reviewId = reviewRound?.reviewRound?.reviewId;
      if (!reviewId) throw new Error('Expected the saved Review binding');
      const readOrdinals = async () => {
        const artifact = await readWith(reviewId, credentials);
        return ReviewArtifactBodyV1Schema.parse(JSON.parse(String(artifact?.body))).rounds.map(round => round.ordinal);
      };
      const press = async (requestId: string, runId = first.runId, reachesDaemon = true) => {
        if (!reachesDaemon) throw new Error('Lost before delivery');
        const input = { runId, continuedReviewId: reviewId, target: { kind: 'detached' as const } };
        const outgoing = { v: 1 as const, requestId, target, input };
        const nextAuthorization = sealExternalActionRequesterAccountContextV1({
          authorization: { v: 1, token: requestId, binding: { ...rootAuthorization.binding,
            actionId: REVIEW_NEW_ROUND_ACTION_ID_V1, requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(outgoing) } },
          credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials),
          purpose: { kind: 'external_action' }, ...recipient, randomBytes,
          invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
        });
        const reply = parseExternalActionDaemonDispatchResult(await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!({
          ...dispatch, actionId: REVIEW_NEW_ROUND_ACTION_ID_V1, envelope: outgoing, executionAuthorization: nextAuthorization,
        }, { authorization: ACTION_API_SERVER_ORIGIN, machineAdmission, signal: new AbortController().signal }));
        const response = reply?.kind === 'response' ? reply.prepared.response : undefined;
        const execution = response?.v === 1 ? response.execution : reply;
        expect(execution, JSON.stringify(execution)).toMatchObject({ ok: true });
        if (response?.v !== 1 || !response.execution.ok) throw new Error('The round was refused');
        return ReviewNativeNewRoundResultV1Schema.parse(response.execution.result);
      };
      const startAndFinish = async (id: string, source?: string) => {
        const nextTurn = createDeferred();
        onTestFinished(() => nextTurn.resolve());
        reviewTurn = nextTurn;
        const result = await press(id, source);
        nextTurn.resolve();
        await executionRuns.waitForTerminal(result.runId);
        return result;
      };
      const initialDeliveries = reviewDeliveries;
      await expect(press('round-dropped', first.runId, false)).rejects.toThrow('Lost before delivery');
      expect(await readOrdinals()).toEqual([1]);
      expect(executionRuns.listPublic()).toHaveLength(1);
      expect(reviewDeliveries).toBe(initialDeliveries);
      const started = await startAndFinish('round-start');
      expect(started.reviewRound).toEqual({ reviewId, roundOrdinal: 2 });
      const repeated = await startAndFinish('round-repeat');
      expect(await readOrdinals()).toEqual([1, 2]);
      expect(executionRuns.listPublic()).toHaveLength(2);
      expect(reviewDeliveries).toBe(initialDeliveries + 1);
      expect(repeated).toMatchObject({ runId: started.runId, reviewRound: started.reviewRound });
      const later = await startAndFinish('later-round', started.runId);
      expect(later.reviewRound).toEqual({ reviewId, roundOrdinal: 3 });
      expect(executionRuns.listPublic()).toHaveLength(3);
      expect(reviewDeliveries).toBe(initialDeliveries + 2);
    }
    if (request.checkRunProofRequired) {
      const firstRun = runs[0];
      if (!runRpc || !firstRun || !material?.contentRoot) throw new Error('Expected the guest’s detached Run');
      expect.soft(Boolean(executionRuns?.get(firstRun.runId)?.guestWorkKey), 'kept Run has a proof key').toBe(true);
      const person = { rpcContext: { machineAdmission }, verifiedPeerAuthority: 'present_user' as const };
      for (const method of [SESSION_RPC_METHODS.EXECUTION_RUN_GET, SESSION_RPC_METHODS.EXECUTION_RUN_WAIT,
        SESSION_RPC_METHODS.EXECUTION_RUN_STOP, SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1,
        SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START]) {
        expect.soft(await runRpc.invokeLocal(method, { sessionId: null, runId: firstRun.runId }, person), method)
          .toMatchObject({ errorCode: 'account_key_proof_required' });
      }
      expect(await runRpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, { sessionId: null }, person))
        .toMatchObject({ runs: [], runsOmittedForProof: 1 });
      const guestWorkKey = deriveScopedWorkProofKeyV1(material.contentRoot, {
        homeId, accountId: requesterId, installationId: installation.installationId,
      });
      const deviceReads = [
        { actionId: EXECUTION_RUN_GET_ACTION_ID_V1, input: { sessionId: null, runId: firstRun.runId },
          result: { run: { runId: firstRun.runId } } },
        { actionId: EXECUTION_RUN_LIST_ACTION_ID_V1, input: { sessionId: null },
          result: { runs: [{ runId: firstRun.runId }] } },
      ];
      for (const read of deviceReads) {
        const readBinding = { ...binding, actionId: read.actionId, requestId: read.actionId };
        const material = { type: 'dataKey' as const, machineKey: randomBytes(32) };
        const envelope = sealExternalActionRequestV2({ writePolicy: 'invocation',
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: readBinding, material, input: read.input, randomBytes });
        const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(envelope);
        const executionAuthorization = sealManagedControllerActionCodecV1({
          authorization: { v: 1, token: read.actionId, binding: {
            ...rootAuthorization.binding, ...readBinding, admittedMachineRole: 'manage', requestEnvelopeDigest,
          } }, material, guestWorkProofKeys: [guestWorkKey], ...recipient, randomBytes,
        });
        const raw = await handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!({
          actionId: read.actionId, envelope, executionAuthorization,
          principal: { accountId: requesterId, authority: 'present_user', authentication }, placement: { machineId, target },
        }, { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal, machineAdmission });
        const delivery = parseExternalActionDaemonDispatchResult(raw);
        const response = delivery?.kind === 'response' ? delivery.prepared.response : undefined;
        expect(response?.v).toBe(2);
        if (response?.v !== 2) throw new Error('Expected the protected Run response');
        const execution = openExternalActionResponseV2({ envelope: response, request: envelope,
          binding: { ...readBinding, requestEnvelopeDigest }, material });
        expect(execution, JSON.stringify(execution)).toMatchObject({ ok: true, result: read.result });
      }
    }
    if (request.checkClaimedWorkflow) {
      const firstRun = runs[0];
      if (!runRpc || !firstRun?.requester) throw new Error('Expected the guest’s detached Run');
      await seedTestServerProfile({ id: firstRun.requester.serverId, serverUrl: homeUrl, homeId });
      const signal = new AbortController().signal;
      const makeWorkflow = (workflowCredentials: typeof credentials) => createWorkflowRunMachineTransport({
        runId: 'claimed-workflow', credentials: workflowCredentials, requesterWorkAttributionV1: firstRun.requester, machineAdmission,
        boundary: { serverId: firstRun.requester.serverId, serverHttpBaseUrl: homeUrl, happyHomeDir: homeDir,
          getObservedServerIdentityId: () => homeId },
        isCurrent: async () => true, signal,
        transport: { machineId, invoke: (method, input, options) => runRpc.invokeLocal(method, input, { ...options, signal }) },
      });
      const key = executionRuns?.get(firstRun.runId)?.guestWorkKey;
      if (!key || !material?.contentRoot) throw new Error('Expected the guest’s encryption material');
      const contentRoot = material.contentRoot;
      const { bindHeldWorkflowRun } = await import('@/persistence');
      const claimWorkflow = (guestWorkKey?: string) => {
        const runDataKey = randomBytes(32);
        const workflow = makeWorkflow(bindHeldWorkflowRun({ ...credentials, encryption: null }, {
          runId: 'claimed-workflow', birth: {
            runDataKey: encodeBase64(runDataKey),
            dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
              purpose: 'workflow-run', contentRoot, dataKey: runDataKey, randomBytes,
            })),
            ...(guestWorkKey ? { guestWorkKey } : {}),
            launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
              workDepthLimit: 4, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
          },
        }));
        onTestFinished(() => workflow.dispose());
        return workflow;
      };
      const workflow = claimWorkflow(key);
      const invoke = (claim: typeof workflow, method: string, input: object) => claim.transport.invoke(method, { sessionId: null, ...input }, {
        localActionContext: { surface: 'agent', authority: 'account_automation',
          executionRunWorkflowRunId: 'claimed-workflow', requesterWorkAttributionV1: firstRun.requester,
          actionRequestId: claim === workflow ? 'guest-workflow-step' : 'legacy-workflow-step', agentStartWorkDepth: 1,
          actionCaller: { kind: 'workflowRun', runId: 'claimed-workflow',
            authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } },
      });
      // Open the protected Run through the captured Workflow, without a device request.
      expect(await workflow.transport.invoke(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
        { sessionId: null, runId: firstRun.runId })).toMatchObject({ run: { runId: firstRun.runId } });
      reviewTurn = undefined;
      const childInput = {
        cwd, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
        instructions: 'Summarize the result.', permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
      };
      const child = await invoke(workflow, SESSION_RPC_METHODS.EXECUTION_RUN_START, childInput);
      expect(child).toMatchObject({ runId: expect.any(String) });
      const { runId } = child as { runId: string };
      expect(await invoke(workflow, SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId }))
        .toMatchObject({ result: { run: { runId, status: 'succeeded' } } });
      expect(await invoke(workflow, SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }))
        .toMatchObject({ run: { runId, status: 'succeeded' } });
      expect(executionRuns?.get(runId)?.requesterWorkAttributionV1).toEqual(firstRun.requester);
      expect(executionRuns?.get(runId)?.guestWorkKey === key).toBe(true);
      const legacy = claimWorkflow();
      const target = { sessionId: null, runId };
      expect.soft(await legacy.transport.invoke(SESSION_RPC_METHODS.EXECUTION_RUN_SEND,
        { ...target, message: 'Continue the task.' })).toMatchObject({ errorCode: 'account_key_proof_required' });
      expect.soft(await legacy.transport.invoke(SESSION_RPC_METHODS.EXECUTION_RUN_GET, target))
        .toMatchObject({ errorCode: 'account_key_proof_required' });
      const legacyChild = await invoke(legacy, SESSION_RPC_METHODS.EXECUTION_RUN_START, childInput);
      expect(legacyChild).toMatchObject({ runId: expect.any(String) });
      const legacyRunId = (legacyChild as { runId: string }).runId;
      expect(legacyRunId).not.toBe(runId);
      expect(await invoke(legacy, SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId: legacyRunId }))
        .toMatchObject({ result: { run: { runId: legacyRunId, status: 'succeeded' } } });
      expect(await invoke(legacy, SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: legacyRunId }))
        .toMatchObject({ run: { runId: legacyRunId, status: 'succeeded' } });
      expect(executionRuns?.get(legacyRunId)?.guestWorkKey).toBeUndefined();
    }
    if (request.repeatReviewerFromRunRead) {
      const firstRun = runs[0];
      if (!runRpc || !firstRun || !material?.contentRoot || !reviewer) throw new Error('Expected the guest’s first detached Run');
      const contentRoot = material.contentRoot;
      const { run } = ExecutionRunGetResponseSchema.parse(await runRpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, {
        sessionId: null, runId: firstRun.runId, includeStructured: false, includeLatestToolResult: false,
      }, { rpcContext: { machineAdmission }, verifiedPeerAuthority: 'present_user' }));
      if (!run.reviewChoicesReceipt) throw new Error('The Run read did not return a reviewer receipt');
      const nextRound = { runId: 'next-run', callId: 'next-call', sidechainId: 'next-sidechain',
        reviewRound: { reviewId: deriveAdmittedDetachedReviewIdV1(authorization.binding), roundOrdinal: 2 } };
      const sendRound = vi.fn<NonNullable<Parameters<typeof createActionExecutor>[0]['executionRunAction']>>(async () =>
        ({ ok: true, result: nextRound }));
      const executor = createActionExecutor({
        executionRunCheckProtocolV2: async (_sessionId, request) => ({ ok: true, exactMachineId: request.targetMachineId }),
        executionRunAction: sendRound,
      });
      const sent = await executor.execute(REVIEW_NEW_ROUND_ACTION_ID_V1, {
        runId: run.runId, target: { kind: 'detached' }, reviewChoicesReceipt: run.reviewChoicesReceipt,
      }, { surface: 'ui', authority: 'present_user', serverId: homeId, executionRunTargetMachineId: machineId });
      expect(sent).toEqual({ ok: true, result: nextRound });
      expect(sendRound).toHaveBeenCalledOnce();
      const [sessionId, input, options] = sendRound.mock.calls[0]!;
      expect(sessionId).toBeNull();
      expect(input).toEqual({ runId: run.runId, actionId: REVIEW_NEW_ROUND_ACTION_ID_V1, input: {} });
      const receipt = options?.runtimeAccountContext?.reviewNewRoundChoicesReceipt;
      if (!receipt) throw new Error('The New round dispatcher dropped the receipt returned by the Run read');
      expect(openRunStartChoicesReceiptV1(contentRoot, { ...rootAuthorization.binding, runId: run.runId }, receipt))
        .toEqual([{ reviewer }]);
    }
    const runOmissions = publicRuns.map(run => run.startContentOmissions);
    return { execution, launched, artifacts, openedSessionReads, machineRequests, runs, runOmissions, reviewInstructions, runOwnerEntered, homeVerifications, findingPrepares };
  }); } finally { await channel.close(); }
}

let runtimeFixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  // Use the installed catalog and real Git owner for the detached Run subject.
  runtimeFixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.agent.opencode', 'happier.provider.cliproxyapi', 'happier.review.roborev', 'happier.scm.backend.git'] } });
});
afterAll(async () => { await runtimeFixture?.dispose(); });
afterEach(() => { reviewRuntimeOptions.length = 0; reviewDeliveries = 0; reviewTurn = undefined; overlappingReviewTurn = undefined; reviewReturnsFinding = true; vi.restoreAllMocks(); resetServerFeaturesClientForTests(); });

describe('a Review with a model reviewer sent to the Machine that holds its Session', () => {
  it.each([false, true])('admits a Try it Review for an agent requester on a different Account’s Machine (encrypted: %s)', async encrypted => {
    const options = { tryApp: true, agentSession: true, installedAccountId: 'machine-custodian', encrypted };
    const review = await startReview(options);
    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({ ok: true });
    expect(review.launched).toHaveLength(1);

    const refused = await startReview({ ...options, session: 'another person' });
    expect(refused.execution).toMatchObject({ ok: false });
    expect(refused.launched).toEqual([]);
    expect(refused.artifacts.size).toBe(0);
  });

  it.each([
    ['the person who installed the Machine', {}],
    ['a person who did not install the Machine', { installedAccountId: 'machine-custodian' }],
    ['an agent Session', { agentSession: true, installedAccountId: 'machine-custodian' }],
    ['an encrypted requester on another Account’s daemon', { encrypted: true, installedAccountId: 'machine-custodian' }],
    ['an encrypted agent Session on another Account’s daemon', { encrypted: true, agentSession: true, installedAccountId: 'machine-custodian' }],
    ['a plain requester on a restricted daemon', { restricted: true, installedAccountId: 'machine-custodian' }],
  ] as const)('starts for %s', async (_requester, request) => {
    const review = await startReview(request);
    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({ ok: true });
    expect(review.launched).toHaveLength(1);
  });

  it.each([
    ['another person’s Session', { session: 'another person' }],
    ['a Session on another Machine', { session: 'another Machine' }],
    ['another person’s Session for an encrypted requester', { session: 'another person', encrypted: true,
      installedAccountId: 'machine-custodian' }],
  ] as const)('refuses %s before saving or starting anything', async (_case, request) => {
    const review = await startReview(request);
    expect(review.execution).toMatchObject({ ok: false });
    expect(review.launched).toEqual([]);
    expect(review.artifacts.size).toBe(0);
  });

  it('refuses a detached Review when an unsigned requester box names another person’s Session caller', async () => {
    const review = await startReview({ unsignedForeignCaller: true });

    expect(review.execution).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
    expect(review.openedSessionReads).not.toContain(otherSessionId);
    expect(review.launched).toEqual([]);
    expect(review.artifacts.size).toBe(0);
  });

  it.each([false, true])('carries the Full guest’s Review admission into an attached finding (encrypted: %s)', async encrypted => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', encrypted });
  });

  it.each([false, true])('keeps the encrypted guest’s Review choices with plan guidance %s', async planStepsGuidance => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', encrypted: true, signedCliRound: true, planStepsGuidance });
  });

  it.each([{ encrypted: false, mode: 'plain' }, { encrypted: true, mode: 'encrypted' }])(
    'continues a Full $mode guest Review through the signed terminal Action', async ({ encrypted }) => {
      await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', encrypted, signedCliRound: true });
    },
  );

  it.each([false, true])('starts and continues a Restricted guest Review with plan guidance %s', async planStepsGuidance => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', encrypted: true,
      restrictedInstallation: true, restrictedDaemonBearer: true, isolatedReviewer: 'role', sessionChanges: true, planStepsGuidance });
  });

  it.each([false, true])('continues a Full guest Review from a CLI Account sign-in (encrypted: %s)', async encrypted => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', encrypted,
      signedCliRound: true, accountRoundSignIn: true });
  });

  it.each([
    { encrypted: false, mode: 'plain' }, { encrypted: true, mode: 'encrypted' },
  ])('opens a first $mode attached Review on the shared account the guest’s pool uses', async ({ encrypted }) => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', encrypted, payer: 'shared pool' });
  });

  it('keeps the Session model and account when the guest has a saved Team pool', async () => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', payer: 'inherit session' });
  });

  it('opens a first attached Review on the guest’s own named account', async () => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', payer: 'own account' });
  });

  it('keeps the empty pool name out of the Run and transcript when its owner starts an attached Review', async () => {
    await startReview({ attachedEngine: true, payer: 'empty pool' });
  });

  it('keeps the empty pool name out of the Run and transcript when a guest starts an attached Review', async () => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', payer: 'empty pool' });
  });

  it('reviews the uncommitted changes in the folder of the encrypted guest’s Session', async () => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', encrypted: true, sessionChanges: true });
  });

  it.each([false, true])('starts and reopens the Restricted guest’s attached Review (stop: %s)', async stopAttached => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', encrypted: true, restrictedInstallation: true,
      stopAttached, restrictedDaemonBearer: stopAttached, sessionChanges: !stopAttached });
  });

  it('composes one Restricted guest Review with separate sign-in selections for two reviewers', async () => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', encrypted: true,
      restrictedInstallation: true, twoReviewers: true });
  });

  it.each([
    { cancelReviewAt: 'readiness' }, { cancelReviewAt: 'started' }, { cancelReviewAt: 'answer lost' },
    { cancelReviewAt: 'readiness', installedAccountId: 'machine-custodian' },
    { cancelReviewAt: 'started', installedAccountId: 'machine-custodian' },
    { cancelReviewAt: 'started', stopAfterCancel: true },
    { cancelReviewAt: 'readiness', hostStopped: true },
    { cancelReviewAt: 'readiness', transportDisconnected: true },
    { cancelReviewAt: 'readiness', prepared: true, installedAccountId: 'machine-custodian' },
    { cancelReviewAt: 'readiness', encrypted: true, installedAccountId: 'machine-custodian' },
    { cancelReviewAt: 'started', encrypted: true, installedAccountId: 'machine-custodian' },
  ] as const)('keeps the round of an admitted start true after its caller left (%o)', async request => {
    // The requester's own computer saves findings with their sign-in; the signed path is another person's computer.
    reviewReturnsFinding = request.cancelReviewAt === 'started' && 'installedAccountId' in request;
    await startReview({ detachedEngine: true, ...request });
  });

  it.each(['waiting', 'left'] as const)('prepares one Review when Start arrives again while its first write is held (first caller %s)', async replayDuringPreparation => {
    await startReview({ detachedEngine: true, installedAccountId: 'machine-custodian',
      encrypted: true, replayDuringPreparation });
  });

  it.each(['readiness', 'started'] as const)('gives one Review and Run to a repeat that arrives while the first start, left at %s, is still ending', async cancelReviewAt => {
    await startReview({ detachedEngine: true, installedAccountId: 'machine-custodian',
      cancelReviewAt, replayAfterLostReply: true, repeatWhileEnding: true });
  });

  it('returns the same Review and Run when Start is replayed after its reply was lost', async () => {
    await startReview({ detachedEngine: true, installedAccountId: 'machine-custodian',
      cancelReviewAt: 'started', replayAfterLostReply: true });
  });

  it('returns the completed Project Review Run after a lost reply on the requester’s own computer', async () => {
    await startReview({ detachedEngine: true, replayFinishedProjectReview: true, replayAfterLostReply: true });
    expect(reviewRuntimeOptions).toHaveLength(1);
  });

  it.each([undefined, 'machine-custodian'])('returns the same attached Review and Run after a lost reply (installed by %s)', async installedAccountId => {
    await startReview({ attachedEngine: true, installedAccountId, replayAfterLostReply: true });
  });

  it('reopens the same attached native new round when the person presses again after losing the reply', async () => {
    await startReview({ attachedEngine: true, replayNewRoundAfterLostReply: true });
  });

  it.each(['fresh', 'continued'] as const)('settles the surplus round and returns the admitted Run when two %s native presses overlap', async overlappingNewRound => {
    await startReview({ attachedEngine: true, overlappingNewRound });
  });

  it('returns the same attached Review Workflow when Start is replayed after its reply was lost', async () => {
    await startReview({ attachedEngine: true, installedAccountId: 'machine-custodian', encrypted: true,
      restrictedInstallation: true, twoReviewers: true, replayAfterLostReply: true });
  });

  it('refuses to record a Review or start a Run if Home withdraws the right before start', async () => {
    const review = await startReview({ detachedEngine: true, installedAccountId: 'machine-custodian',
      rightWithdrawnBeforeStart: true });
    expect(review.execution).toMatchObject({ kind: 'invalid_request', errorCode: 'invalid_envelope',
      failureCause: { nativeErrorReason: 'requester_prepare_refused' } });
    expect(review.homeVerifications.ingress).toBe(1);
    expect(review.artifacts.size).toBe(0);
    expect(review.runOwnerEntered).toBe(false);
  });

  it.each(['plain', 'e2ee'] as const)('starts a detached Review with the App’s default folder for an Account in %s mode', async mode => {
    await startReview({ detachedEngine: true, encrypted: mode === 'e2ee', useAppDefaultFolder: true,
      installedAccountId: 'machine-custodian' });
  });

  it('creates a signed detached native Run for the requester with one passive readiness read', async () => {
    const review = await startReview({ detachedEngine: true, installedAccountId: 'machine-custodian' });

    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({
      ok: true, result: { results: [{ ok: true, result: { runId: expect.any(String) } }] },
    });
    expect(review.runs).toEqual([{ runId: expect.any(String),
      requester: expect.objectContaining({ accountId: requesterId, machineId, serverId: homeId }) }]);
    expect(review.machineRequests.filter(method => method === RPC_METHODS.CAPABILITIES_DESCRIBE))
      .toEqual([RPC_METHODS.CAPABILITIES_DESCRIBE]);
    expect(review.machineRequests).not.toContain(RPC_METHODS.CAPABILITIES_DETECT);
    expect(review.findingPrepares).toEqual([{ body: expect.anything(), signature: expect.any(String) }]);
  });

  it('starts the guest’s detached Review on a Full installation with their named sign-in and read-only workspace access', async () => {
    const review = await startReview({ detachedEngine: true, encrypted: true, installedAccountId: 'machine-custodian' });

    expect(review.machineRequests.slice(0, 2), JSON.stringify(review.execution)).toEqual([
      RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE,
      RPC_METHODS.CAPABILITIES_DESCRIBE,
    ]);
    expect(review.machineRequests.filter(method => method === RPC_METHODS.CAPABILITIES_DESCRIBE))
      .toEqual([RPC_METHODS.CAPABILITIES_DESCRIBE]);
    expect(review.machineRequests).not.toContain(RPC_METHODS.CAPABILITIES_DETECT);
    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({
      ok: true, result: {
        reviewRound: { reviewId: expect.any(String), roundOrdinal: 1 },
        results: [{ ok: true, result: { runId: expect.any(String) } }],
      },
    });
    expect(review.runs).toEqual([{ runId: expect.any(String),
      requester: expect.objectContaining({ accountId: requesterId, machineId, serverId: homeId }) }]);
    expect(review.artifacts.size).toBe(1);
    expect(review.reviewInstructions[0]).toContain(requesterReviewer.instructionsOverride[0]!.text);
    expect(review.reviewInstructions[0]).not.toContain(ownerReviewer.instructionsOverride[0]!.text);
    expect(reviewRuntimeOptions).toEqual(expect.arrayContaining([expect.objectContaining({ workspaceWrites: 'deny' })]));
  });

  it.skipIf(process.platform !== 'linux').each(['role', 'engine'] as const)(
    'admits an awake Restricted guest’s Review through isolated native launch using the %s',
    async isolatedReviewer => {
      const review = await startReview({ attachedEngine: true, encrypted: true, restrictedInstallation: true,
        restrictedDaemonBearer: true, installedAccountId: 'machine-custodian', sessionChanges: true, isolatedReviewer });
      expect(review.execution).toMatchObject({ ok: true, result: { results: [{ ok: true }] } });
      expect(review.reviewInstructions[0]).toContain('role_id="reviewer"');
      expect(review.reviewInstructions[0]).not.toContain(ownerReviewer.instructionsOverride[0]!.text);
    },
  );

  it('starts the guest’s detached Review on a Restricted installation with their named sign-in', async () => {
    const review = await startReview({ detachedEngine: true, encrypted: true, restrictedInstallation: true,
      installedAccountId: 'machine-custodian' });

    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({
      ok: true, result: { results: [{ ok: true, result: { runId: expect.any(String) } }] },
    });
    expect(review.runs).toEqual([{ runId: expect.any(String),
      requester: expect.objectContaining({ accountId: requesterId, machineId, serverId: homeId }) }]);
    expect(review.reviewInstructions[0]).toContain(requesterReviewer.instructionsOverride[0]!.text);
  });

  it.each([
    { encrypted: true, installedAccountId: undefined },
    { encrypted: false, installedAccountId: 'machine-custodian' },
    { encrypted: false, installedAccountId: undefined },
  ])('starts a detached Review on a Restricted installation ($encrypted, $installedAccountId)', async request => {
    const review = await startReview({ ...request, detachedEngine: true, restrictedInstallation: true });

    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({
      ok: true, result: { results: [{ ok: true, result: { runId: expect.any(String) } }] },
    });
    expect(review.runs).toEqual([{ runId: expect.any(String),
      requester: expect.objectContaining({ accountId: requesterId, machineId, serverId: homeId }) }]);
    if (!request.encrypted && request.installedAccountId) {
      expect(review.runOmissions).toEqual([['project_setup', 'skill']]);
    }
  });

  it('requires a device proof to open an encrypted guest’s detached Run', async () => {
    await startReview({ detachedEngine: true, encrypted: true, installedAccountId: 'machine-custodian', checkRunProofRequired: true });
  });

  it.each(['full', 'restricted'] as const)('requires the claimed Workflow key to send to or read a finished Run (%s)', async accessClass => {
    await startReview({ detachedEngine: true, encrypted: true, installedAccountId: 'machine-custodian',
      restrictedInstallation: accessClass === 'restricted', checkClaimedWorkflow: true });
  });

  it('carries the reviewer from the first detached Run read into New round', async () => {
    await startReview({ detachedEngine: true, encrypted: true, installedAccountId: 'machine-custodian', repeatReviewerFromRunRead: true });
  });

  it.each(['encrypted', 'plain'] as const)('starts a %s guest Review with a probed Provider connection absent from the Machine owner’s catalog', async mode => {
    const key = 'synthetic-guest-provider-key';
    const vendor = createServer((request, response) => {
      response.statusCode = request.headers.authorization !== `Bearer ${key}` ? 401
        : request.method === 'POST' && request.url === '/v1/responses' ? 200 : 404;
      response.end('{}');
    });
    const vendorFetch = globalThis.fetch;
    await new Promise<void>(resolve => vendor.listen(0, '127.0.0.1', resolve));
    try {
      const address = vendor.address();
      if (!address || typeof address === 'string') throw new Error('Expected a local vendor');
      const endpoint = `http://127.0.0.1:${address.port}/v1`;
      const selection = ProviderBoundModelRefSchema.parse({ agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: 'guest-provider', modelId: 'fixture' });
      const connectionId = ProviderConnectionIdSchema.parse('guest-provider');
      const secretRef = formatSharedSavedSecretRefV1('guest-provider-key');
      const settings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [{
        v: 1, id: connectionId, role: 'named', displayName: 'Guest Provider', displayNameMode: 'custom',
        revision: 1, createdAt: 1, updatedAt: 1, source: { kind: 'custom', template: {
          v: 1, name: 'Guest Provider',
          endpointTemplates: [{ id: 'responses', protocol: 'openai-responses', baseUrl: endpoint,
            capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
          catalog: { source: 'probe', manualModelPolicy: 'allowed',
            probes: [{ endpointTemplateId: 'responses', path: '/models', parser: 'openai-models' }] },
          credential: { kind: 'apiKey', slotId: 'apiKey', required: true,
            transports: [{ id: 'bearer', uses: ['probe', 'runtime'], protocols: ['openai-responses'],
              destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } }] },
        } },
      }], secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: secretRef } } } });
      const resolved = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: settings,
        registry: { providersByContributionKey: new Map() }, dnsEvidenceByEndpointUrl: new Map() });
      if (resolved.status !== 'resolved') throw new Error(`Expected the guest Provider connection: ${resolved.status}`);
      const { connectionSecurityFingerprint, endpointSetFingerprint } = resolved.record;
      const { catalog } = splitProviderSettingsV1({ ...settings, machineGrants: [{
        v: 1, connectionId, machineId, connectionSecurityFingerprint, endpointSetFingerprint, confirmedAt: 1,
      }] });
      const providers = readRunProvidersV1([connectionId], { snapshot: { status: 'ready', revision: 1, catalog },
        definitions: [], computer: { kind: 'machine', machineId } });
      const providerKeys = await lendRunProviderKeysV1(listRunProviderKeyRefsV1(providers, { machineId, own: false }),
        async () => new Map([[secretRef, { value: key, sendable: true }]]));
      let launchFailed: unknown;
      const review = await startReview({ encrypted: mode === 'encrypted', detachedEngine: true,
        restrictedInstallation: mode === 'plain', installedAccountId: 'machine-custodian',
        provider: { selection, signIns: { providers, providerKeys } },
        afterStart: async (_execute, context) => {
          const options = reviewRuntimeOptions[0];
          expect(options?.modelSelection).toEqual(selection);
          if (!options?.runId || !options.backendTarget) throw new Error('Expected the admitted Review Run');
          const resolver = createExecutionRunAccountSettingsSnapshotResolver({ machineId,
            serverHttpBaseUrl: 'https://review-home.test', isOwnerCurrent: () => true,
            readCredentials: async () => { throw new Error('Unexpected installed Account read'); }, onSettings() {} });
          const signal = context.signal ?? new AbortController().signal;
          try {
            const ownerProjection = createRuntimeProviderModelManagementServices({
              machineId, happyHomeDir: runtimeFixture.happyHomeDir, featureGate: { isEnabled: () => true },
              getAccountSettingsSnapshot: () => ({ source: 'network', settings: accountSettingsParse({}),
                settingsVersion: 1, loadedAtMs: 1, scopeKey: 'machine-custodian', settingsSecretsReadKeys: [],
                providerConnectionsCatalog: { status: 'ready', revision: 1,
                  catalog: splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog } }),
              acquireRuntimeLease: async () => {
                const lease = runtimeFixture.controller.tryAcquireRuntimeRegistry();
                if (!lease) throw new Error('Expected the Machine’s agent registry');
                return lease;
              },
              modelSettingsMutation: async () => { throw new Error('Unexpected Provider catalog write'); },
            });
            const launch = await prepareExecutionRunRuntimeProviderLaunch({
              runnerAgentTarget: options.runnerAgentTarget,
              scope: 'detached', runId: options.runId, selection: options.modelSelection, machineId, agentId: 'codex',
              backendTarget: options.backendTarget, connectedServices: null, happyHomeDir: runtimeFixture.happyHomeDir,
              resolveProvidersFeatureEnabled: () => true, readModelProjection: (request, signal) => ownerProjection.projectModels(request, signal),
              resolveAccountSettingsSnapshot: resolver.forInvocation({ signal, localActionContext: context }),
              signal, runtimeRegistryLease: runtimeFixture.lease,
            });
            try {
              expect(launch.providerBinding).toMatchObject({ connectionId, model: { id: selection.modelId } });
              // The stand-in consumes the URL and credential the real launch prepared.
              const url = launch.providerBinding?.upstream.normalizedUrl;
              if (!url) throw new Error('Expected the admitted vendor URL');
              const response = await vendorFetch(`${url}/responses`, {
                method: 'POST', headers: { authorization: `Bearer ${launch.environment.HAPPIER_CODEX_PROVIDER_API_KEY}` },
              });
              await response.arrayBuffer();
              expect(response.status).toBe(200);
            } finally { await launch.cleanupOnExit?.(); }
          } catch (error) { launchFailed = error; }
          finally { await resolver.dispose(); }
        } });
      if (launchFailed) throw launchFailed;
      expect(review.execution, JSON.stringify(review.execution)).toMatchObject({ ok: true, result: { results: [{ ok: true }] } });
    } finally { await new Promise<void>((resolve, reject) => vendor.close(error => error ? reject(error) : resolve())); }
  });

  it.each([
    { name: 'the person who installed the Machine', newRoundOf: { startedBy: 'machine-custodian' } },
    { name: 'another guest', newRoundOf: { startedBy: 'another-guest' } },
    { name: 'another person, in a Session this guest cannot open', newRoundOf: { startedBy: 'another-guest', sessionId: otherSessionId },
      session: 'another person' as const },
  ])('refuses a plain guest a new round of a Run of $name before anything starts', async ({ newRoundOf, session }) => {
    const review = await startReview({ detachedEngine: true, installedAccountId: 'machine-custodian', newRoundOf, session });

    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({ ok: false });
    if (!session) expect(review.execution).toMatchObject({ errorCode: 'execution_run_not_found' });
    expect(review.runOwnerEntered).toBe(false);
    expect(review.artifacts.size).toBe(0);
    expect(review.launched).toEqual([]);
  });

  it('replays a settled plain detached new round without admitting a second Run', async () => {
    reviewReturnsFinding = false;
    await startReview({ detachedEngine: true, replayDetachedRound: true });
  });

  it('lets a plain guest name their own finished Run for a new round', async () => {
    const review = await startReview({ detachedEngine: true, installedAccountId: 'machine-custodian', newRoundOf: { startedBy: requesterId } });

    expect(review.execution, JSON.stringify(review.execution)).not.toMatchObject({ errorCode: 'execution_run_not_found' });
  });

  it('refuses the detached native Review for an unsigned foreign Session caller', async () => {
    const review = await startReview({ detachedEngine: true, unsignedForeignCaller: true,
      installedAccountId: 'machine-custodian' });

    expect(review.execution).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
    expect(review.openedSessionReads).not.toContain(otherSessionId);
    expect(review.runs).toEqual([]);
    expect(review.machineRequests).toEqual([]);
    expect(review.artifacts.size).toBe(0);
  });

  it('reuses the fresh Review admission and reopens its records after replay', async () => {
    const review = await startReview({ restricted: true, encrypted: true, installedAccountId: 'machine-custodian' });
    expect(review.execution).toMatchObject({ ok: true });
    expect(review.launched).toHaveLength(1);
    expect(review.artifacts.size).toBe(1);
    expect(review.homeVerifications).toEqual({ ingress: 1, fresh: 0, otherTarget: 0, replay: 1 });
  });

  it('does not use the ingress Review ports for another target', async () => {
    const review = await startReview({ restricted: true, encrypted: true, installedAccountId: 'machine-custodian', checkOtherTarget: true });
    expect(review.execution).toMatchObject({ ok: true });
    expect(review.homeVerifications.otherTarget).toBe(1);
  });

  it('refuses a second Session under the same admitted request', async () => {
    let second: unknown;
    const review = await startReview({ afterStart: async (execute, context) => {
      second = await execute(actionId, reviewInput(otherSessionId), { ...context, actionRequestId: 'second-review',
        defaultSessionId: otherSessionId, externalActionTarget: { kind: 'session', sessionId: otherSessionId } });
    } });
    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({ ok: true });
    expect(second, JSON.stringify(second)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied',
      failureCause: { errorCode: 'issuer_target' } });
    expect(review.launched).toHaveLength(1);
  });

  it.each([
    { from: 'the person', agentSession: false, guestSignIn: false },
    { from: 'an agent Session', agentSession: true, guestSignIn: false },
    { from: 'an agent Session on another person’s Machine', agentSession: true, guestSignIn: true },
  ])('starts and settles an encrypted restricted Review with scoped custody from $from', async ({ agentSession, guestSignIn }) => {
    const review = await startReview({ restricted: true, encrypted: true, agentSession, guestSignIn, installedAccountId: 'machine-custodian' });
    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({ ok: true });
    expect(review.artifacts.size).toBe(1);
    expect(review.launched).toHaveLength(1);
    expect(review.machineRequests).toEqual([]);
  });

  it.each([
    ['missing', 'installation_key_unbound'],
    ['mismatched', 'installation_key_mismatch'],
  ] as const)('refuses a %s requester installation pin before sending Review material', async (executorKeyPin, errorCode) => {
    await expect(startReview({ encrypted: true, installedAccountId: 'machine-custodian', executorKeyPin }))
      .rejects.toMatchObject({ errorCode, effectAttempted: false });
  });

  it('confines restricted child effects to the admitted Review and refuses host file reads', async () => {
    let host: unknown;
    let other: unknown;
    const review = await startReview({ restricted: true, installedAccountId: 'machine-custodian',
      afterStart: async (execute, context) => {
        host = await execute('daemon.filesystem.readFile', { rootPath: '/', path: '/etc/passwd' }, context);
        other = await execute(actionId, { ...reviewInput(otherSessionId), target: { kind: 'detached' } },
          { ...context, actionRequestId: 'another-review' });
      } });
    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({ ok: true });
    expect(host).toMatchObject({ ok: false });
    expect(other).toMatchObject({ ok: false });
    expect(review.launched).toHaveLength(1);
    expect(review.artifacts.size).toBe(1);
    expect(review.machineRequests).toEqual([]);
  });

  it('takes no admitted Session from the request itself', async () => {
    const review = await startReview({ forgedAdmission: true });
    // The authorization schema is strict, so a sender-written admission fails its parse at ingress.
    expect(review.execution).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
    expect(review.launched).toEqual([]);
    expect(review.artifacts.size).toBe(0);
  });
});
