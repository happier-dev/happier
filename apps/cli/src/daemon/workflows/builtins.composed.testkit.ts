import { WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseWorkflowReadingReportV1 } from '@happier-dev/protocol/workflows/commandOutputV1';
import { WORKFLOW_CONTINUATION_REVISION_RESULT_V1, WORKFLOW_FINAL_REPORT_RESULT_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { projectWorkflowGoalCriterionV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import { ReviewCommentListActionRequestV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { createReviewCommentListPredicate } from '@happier-dev/protocol/reviews/comments/queries';
import { createTestWorkflowCoordinator as createWorkflowCoordinator } from './workflowCoordinator.testkit';
import axios from 'axios';
import { readArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createKeepingArtifactHome, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountSealCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createRequesterHopFixture } from '@/testkit/auth/requesterHop';
import { createWorkflowFinalActionReportSettlement, createWorkflowStepReportPublication, createWorkflowStepReportSettlement } from './workflowStepReports';
import { z } from 'zod';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';
import { UpdateSchema } from '@/api/types';
import { invalidateActiveAutomationRun, type ActiveAutomationRun } from '@/daemon/automation/automationRunInvalidation';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { withAdmittedSessionRun } from '@/agent/runtime/bridges/executionRun/testkit/admittedSessionRun.composed';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { DEEPSEC_PLUGIN } from '../../../../../packages/plugins/review-deepsec/src/manifest';
import type { ReviewEngineListItem } from '@happier-dev/protocol/reviews/reviewEngines';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { readAdmittedWorkflowRunVisibleTeamIdV1 } from '@happier-dev/protocol/workflows/workflowRunVisibilityV1';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { expect, onTestFinished, vi } from 'vitest';
import { registerSessionControlHandlers } from '@/rpc/handlers/sessionControls';
import type { Metadata } from '@/api/types';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { WaitForSessionInputReplyResult } from '@/session/services/sendSessionMessage';
import { createSessionBoundScmAction } from '@/scm/actions/sessionBoundAction';
import { ActionIdSchema, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, buildBackendTargetKeyV2, readBackendTargetRefV2, createActionExecutor, type ActionExecutorDeps, type ActionExecutorContext, type JsonValue, StrictJsonValueSchema, ActionsSettingsV1Schema, type ActionsSettingsV1, type ReviewCommentV1, ResolvedRoleV1Schema } from '@happier-dev/protocol';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { type ActionDefinitionV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '@happier-dev/plugins-scm-github/manifest';
import { GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1, TRIAGE_READ_ENTRY_DETAIL_ACTION_ID_V1, TRIAGE_RESOLVE_RESOURCE_ACTION_ID_V1 } from '../../../../../packages/protocol/src/workflows/workflowEffectActionIdsV1';
import { ReviewCommentActionOutputSchemasV1, type ReviewCommentPrincipalHeaderV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { createNativeRunHappierMcpBridge } from '@/agent/runtime/bridges/executionRun/nativeRunHappierMcpBridge';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { type AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { admitAgentNativeMcpPlacementForHost, createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { readWorkflowRunStorageAfterReconnect } from './workflowRunStorageClient';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import type { ReadPullRequestComparisonPage } from '@/scm/comparisons/readPullRequestComparisonPage';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import type { ReviewVerificationScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionCompletionRunObservationV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema, withExecutionRunStartFailureDetails } from '@happier-dev/protocol';
import { materializeWorkflowAcceptedSnapshotV1, resolveBuiltinWorkflowDefinitionV1, type WorkflowDefinitionV1, type WorkflowStep, WorkflowDefinitionV1Schema, WorkflowTriggerRemoveRequestV1Schema, prepareWorkflowRunStartV1 } from '@happier-dev/protocol/workflows';
import { WorkflowRuntimeInterruption, workflowInvocationKey, type WorkflowActionExecutor, type WorkflowCoordinatorResult, type WorkflowStepExecutor } from './coordinator';
import { bindAutomationWorkflowInputs, WorkflowInputResolutionError, type WorkflowJsonValue } from './input';
import { createWorkflowSessionStepExecutor, createProductionWorkflowConversationOwner } from './sessionStepExecutor';
import { readSavedAppFeatures } from './savedAppFeatures';
import { materializeWorkflowSessionReview } from './reviewSessionStep';
import { enqueueWorkflowSessionInput, type observeWorkflowSessionInputResult } from './stepExecution';
import { buildWorkflowActionContext, createWorkflowActionReplayStartContextReader } from './workflowActionContext';
import { createWorkflowDetachedExecutionRunStepExecutor, createWorkflowStepExecutorDispatcher } from './executionRunStepExecutor';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { readWorkflowReviewEndOutcome, settleWorkflowReviewRound } from './reviewRoundSettlement';
import { createProductionWorkflowSessionContextReader } from './workflowSessionContext';
import { createWorkflowGoalCheckSettlement, readWorkflowGoalCheckBatchForTrigger } from './workflowGoalChecks';
import type { ReadGoalReviewRound } from '@/session/goalControls/goalReviewCompletion';
import { mergeSessionWorkStateMetadataV1, rebaseSessionWorkStateGoalConditionsV1, settleSessionGoalEditV1, completeSessionGoalByPersonV1, completeSessionGoalWithReviewsV1, writeSessionGoalConditionFieldsV1, writeSessionGoalCheckAnswersV1, type SessionGoalCheckBatchV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { readSessionWorkStatePrimaryGoalV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { createCoordinatorWorkspaceResolver, prepareWorkflowAcceptedWorkspaceTarget, verifyWorkflowWorkspaceCurrentness, type WorkflowWorkspaceDescriptor } from './resolveWorkflowWorkspace';
import { AgentProfile } from '@/agent/executionRuns/profiles/agent/AgentProfile';
import { ExecutionRunResultContractV1Schema } from '@happier-dev/protocol/execution/runs/resultContractV1';
import { routeSessionGoalControl } from '@/session/goalControls/sessionGoalControlRouter';
import { projectSessionOwnerCompatibilityViewV1, SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { SessionGoalGetResponseV1Schema, SessionGoalSetRequestV1Schema, type SessionGoalSetRequestV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { readSessionWorkStateV1FromMetadata, SessionWorkStateV1Schema, type SessionWorkStateItemV1, type SessionWorkStateV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { WORKFLOW_RUN_CANCEL_ACTION_ID_V1, WORKFLOW_RUN_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { workflowExperimentCheckBlocks } from '@happier-dev/protocol/workflows/workflowExperimentV1';
import { createWorkflowTriggerActions, type WorkflowTriggerActionsDependencies } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import type { AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerDetailSchema } from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationSessionLifecycleTriggerSchema, projectAutomationSessionLifecycleStructuralTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { openAutomationTriggerDefinitionStoredEnvelopeV1, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { ScmComparisonCaptureActionInputSchema, ScmComparisonCaptureActionOutputSchema, ScmComparisonCaptureInputSchema, ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createWorkflowMaterializationHostV1 } from '@happier-dev/protocol/actions/executor/workflowMaterializationHost';
import { bindManagedRunStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { WorkflowRunGetResultV1Schema, WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { projectExperimentRun } from '../../../../ui/sources/sync/domains/workflows/experimentRun';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowFinalResultStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createWorkflowRunUsageAccumulatorV1, WorkflowRunSummaryV1Schema, type WorkflowUsageV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import type { SessionMessageReplyOutcomeV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import historicalReviewAndConvergeV1 from '../../../../../packages/protocol/src/workflows/fixtures/historicalReviewAndConvergeV1.json';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { projectReviewNeedsYouV1, type ReviewRequestedReviewerV1, type ReviewVerdictV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { reviewReviewerIdsForStartV1, type ReviewStartInput } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewWalkthroughRequestSchema, type ReviewWalkthroughRequest } from '@happier-dev/protocol/reviews/reviewNarration';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';

export const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };

export const engine = buildBackendTargetKeyV2(agentTarget);

export const otherAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };

export const otherEngine = buildBackendTargetKeyV2(otherAgentTarget);

export const deepSecEngine: ReviewEngineListItem = { value: 'deepsec',
  engineId: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: DEEPSEC_PLUGIN.manifest.id, localId: 'deepsec' } }),
  label: 'DeepSec', enabled: true, capabilities: { structuredNarration: false }, retentionPolicy: 'ephemeral' };

export const defaultWorkspace = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };

export const workspace = defaultWorkspace;

export const credentials = { token: 'native-boundary-fixture', encryption: null };

// Persisted user choices at the Account-settings boundary, not an executor
// bypass or a mocked policy decision. Default confirmation is tested separately.
export const allowedCommentActions = ActionsSettingsV1Schema.parse({ v: 1,
  approvalWaivedSurfaces: { 'reviews.comments.transition': ['agent'], 'reviews.comments.setDisposition': ['agent'] } });

export const askCommentActions = ActionsSettingsV1Schema.parse({ v: 1,
  actions: { 'reviews.comments.transition': { approvalRequiredSurfaces: ['agent'] },
    'reviews.comments.setDisposition': { approvalRequiredSurfaces: ['agent'] } } });

export const allowedPrAction = ActionsSettingsV1Schema.parse({ v: 1,
  approvalWaivedSurfaces: { 'scm.pullRequest.openOrReuse': ['agent'] } });

export function builtin(id: string): WorkflowDefinitionV1 {
  const resolved = resolveBuiltinWorkflowDefinitionV1(id);
  if (!resolved) throw new Error(`Missing built-in ${id}`);
  return resolved.definition;
}

export function historicalReview(): WorkflowDefinitionV1 {
  return WorkflowDefinitionV1Schema.parse(historicalReviewAndConvergeV1);
}

export function engineReviewers(engineIds: readonly string[]) {
  return engineIds.map(engineId => ({ kind: 'engine' as const, engineId }));
}

type AcceptanceOptions = Partial<Pick<Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0], 'admission'>> & {
  source?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['source'];
  workspaceTarget?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['workspaceTarget'];
  effects?: Partial<Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['effects']>;
  roleOverrides?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['roleOverrides'];
  observeSessionAccess?: () => boolean;
  authorization?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['authorization'];
  authenticatedStarterV1?: NonNullable<Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['origin']>['authenticatedStarterV1'];
  contributedActions?: readonly ActionDefinitionV1[];
};

export async function accepted(definition: WorkflowDefinitionV1, evidence: Record<string, WorkflowJsonValue> = {}, origin = true, discussion = false,
  options?: AcceptanceOptions) {
  const inputs = bindAutomationWorkflowInputs({ definition, evidence });
  const result = await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
    source: options?.source ?? { kind: 'inline' }, inputs, machineId: workspace.machineId, executionTarget: { kind: 'session' },
    workspaceTarget: options?.workspaceTarget ?? { project: workspace }, origin: { kind: 'direct', ...(origin && !discussion ? { originSessionId: 'origin' } : {}),
      ...(options?.authenticatedStarterV1 ? { authenticatedStarterV1: options.authenticatedStarterV1 } : {}),
      ...(discussion ? { discussion: { discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'question', throughSeq: 2 } } : {}) },
    authorization: options?.authorization ?? { principal: { kind: 'host' } },
  }, roleSelection: { defaultEngine: { agentTargetKey: engine }, availableAgentTargetKeys: [engine, otherEngine] },
  roleOverrides: options?.roleOverrides, admission: options?.admission ?? { kind: 'user' }, effects: {
    resolveSessionTarget: async (value) => {
      const address = typeof value === 'string' ? { serverId: 'home', sessionId: value } : value;
      return (options?.observeSessionAccess?.() ?? true) && isJsonObject(address)
        && address.serverId === 'home' && typeof address.sessionId === 'string'
        ? { address: { serverId: address.serverId, sessionId: address.sessionId }, machineId: workspace.machineId } : null;
    }, // authorized Session metadata/transport boundary
    resolveTargetAvailability: async () => true, // native installed-engine inventory boundary
    readActionContract: async (id) => {
      const parsed = ActionIdSchema.safeParse(id);
      if (!parsed.success) {
        const definition = options?.contributedActions?.find(action => action.id === id);
        return definition ? freezeWorkflowActionContractV1(definition) : null;
      }
      const spec = getActionSpec(parsed.data);
      return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(spec));
    },
    ...options?.effects,
  } });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.snapshot;
}

type NativeRun = { localInputId: string; value: JsonValue; intent: string; failed?: boolean };

type Fixtures = {
  prepareStep?: Parameters<typeof createWorkflowCoordinator>[0]['prepareStep'];
  settleStepResult?: Parameters<typeof createWorkflowCoordinator>[0]['settleStepResult'];
  settleFinalActionReport?: Parameters<typeof createWorkflowCoordinator>[0]['settleFinalActionReport'];
  machineMaterialization?: ReturnType<typeof createWorkflowMaterializationHostV1>;
  readWorkflowManagedDefaults?: import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1').WorkflowMaterializationEffectsV1['readScheduledRoleManagedDefaults'];
  readTryItTurn?: (input: Parameters<NonNullable<Parameters<typeof createWorkflowSessionStepExecutor>[0]['materializeReview']>>[0]) => ReturnType<NonNullable<Parameters<typeof materializeWorkflowSessionReview>[0]['readTryItTurn']>>;
  observeSessionStart?: (params: Parameters<WorkflowStepExecutor>[0]) => void;
  beforeInvocationCommit?: (fact: Parameters<ReturnType<typeof createInMemoryWorkflowCoordinatorStore>['commitFact']>[0]) => void;
  beforeGoalCheckPublish?: (batch: SessionGoalCheckBatchV1) => void | Promise<void>;
  /** Home's Reviews: outside this recipe, and read with their real owner in the Server's Review tests. */
  readGoalReviewRound?: ReadGoalReviewRound;
  goalCheckTrigger?: Readonly<{
    firing: Parameters<typeof readWorkflowGoalCheckBatchForTrigger>[1];
    read: Parameters<typeof readWorkflowGoalCheckBatchForTrigger>[2];
  }>;
  onInvocationCommitted?: (row: ReturnType<ReturnType<typeof createInMemoryWorkflowCoordinatorStore>['list']>[number]) => void;
  workSessionId?: string;
  observeWorkerWorkspace?: (workspace: WorkflowWorkspaceDescriptor,
    base: ActionExecutorContext['sessionStartBaseProvenance']) => void;
  readRunControl?: () => Promise<'running' | 'cancel_requested'>;
  emptyReviewComparison?: boolean | (() => Promise<boolean>);
  readPullRequestComparisonPage?: ReadPullRequestComparisonPage;
  realReviewComparison?: boolean;
  sourceMetadata?: import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1').SessionOwnerMetadataV1['work'];
  readReviewManagedDefaults?: () => Promise<import('@happier-dev/protocol/teams/managedDefaults').ManagedSessionDefaultsContext>;
  observeReviewComparison?: (input: z.infer<typeof ScmComparisonCaptureInputSchema>, context: ActionExecutorContext) => void;
  reviewCreateFailure?: ActionExecuteFailure;
  onReviewCreated?: () => void;
  workDepthLimit?: number;
  openedPullRequestHead?: string;
  attachPullRequest?: Parameters<typeof createSessionBoundScmAction>[1]['invokeSessionPullRequestBinding'];
  reviewCounts?: { total: number; needsDecision: number } | (() => { total: number; needsDecision: number });
  reviewRequests?: readonly ReviewRequestedReviewerV1[];
  reviewVerdicts?: readonly ReviewVerdictV1[];
  serverId?: string;
  happierGoal?: boolean;
  completeGoalUnavailable?: boolean;
  prepareNativeGoalOwner?: () => Promise<void>;
  nativeGoal?: { kind: 'claude' | 'codex'; opens: boolean; clearFails?: true };
  checks?: readonly JsonValue[];
  rawAgentOutput?: (value: JsonValue) => string;
  agentResult?: JsonValue;
  triggeringPendingRequest?: NonNullable<import('@happier-dev/protocol/sessions/control/contract').SessionStatusResult['pendingRequests']>[number];
  sessionUserActionAnswer?: ActionExecutorDeps['sessionUserActionAnswer'];
  opinion?: 'agree' | 'disagree' | 'uncertain';
  opinionConditionAnswers?: JsonValue;
  recentSessionTurn?: string;
  onWorkflowRunRead?: (actionRequestId: string | null | undefined) => void;
  sessionContext?: ReturnType<typeof createProductionWorkflowSessionContextReader>;
  goalConditions?: SessionGoalSetRequestV1['conditions'];
  usage?: number; budget?: number;
  session?: (id: string, input: Parameters<WorkflowStepExecutor>[0]['input'], step: Parameters<WorkflowStepExecutor>[0]) => JsonValue | Promise<JsonValue>;
  reply?: (sessionId: string, stepId: string) => SessionMessageReplyOutcomeV1 | undefined;
  sessionInputResult?: (sessionId: string, localId: string, stepId: string) => Promise<Extract<WaitForSessionInputReplyResult, { ok: true }>['result']>;
  discussionRead?: NonNullable<ActionExecutorDeps['discussionAction']>;
  appShellAction?: ActionExecutorDeps['appShellAction'];
  sessionList?: ActionExecutorDeps['sessionList'];
  sessionActivityGet?: ActionExecutorDeps['sessionActivityGet'];
  reviewerFailureCode?: string;
  reviewerUsage?: WorkflowUsageV1;
  reviewerProvisioningRefusal?: 'retained' | 'first';
  messageRefusal?: string;
  reviewerStartRefusal?: 'agent_isolation_unavailable';
  detachedReviewerStartFailure?: ActionExecuteFailure;
  readExecutionProtocol?: ActionExecutorDeps['executionRunCheckProtocolV2'];
  reviewCatalogRefusal?: boolean;
  reviewPartial?: boolean;
  reviewLaunchFailureAgentId?: string;
  /** The narrating Run is a native boundary; its request and place in the Workflow are real. */
  startWalkthrough?: (request: ReviewWalkthroughRequest) => unknown;
  requireReviewWorkflowReadProof?: boolean;
  comments?: () => readonly ReviewCommentV1[];
  useReviewCommentListFilters?: boolean;
  scmHead?: () => string;
  scmComparison?: (input: ReturnType<typeof ScmComparisonCaptureActionInputSchema.parse>) => Promise<ReturnType<typeof ScmComparisonCaptureActionOutputSchema.parse>>;
  panelCommentIds?: readonly string[];
  judgeVerdicts?: JsonValue[];
  commentWrite?: (actionId: string, input: unknown, principal?: ReviewCommentPrincipalHeaderV1 | null) => Promise<unknown>;
  actionsSettings?: ActionsSettingsV1;
  approvalsCreate?: ActionExecutorDeps['approvalsCreate'];
  readApprovalProfile?: ActionExecutorDeps['readApprovalProfile'];
  approvalsGet?: ActionExecutorDeps['approvalsGet'];
  approvalsUpdate?: ActionExecutorDeps['approvalsUpdate'];
  observeApproval?: WorkflowActionExecutor['observeApproval'];
  workflowAction?: ActionExecutorDeps['workflowAction'];
  readWorkflowAction?: NonNullable<ActionExecutorDeps['workflowAction']>;
  deploymentAction?: ActionExecutorDeps['deploymentAction'];
  homeDomainAction?: ActionExecutorDeps['homeDomainAction'];
  internalTaskAction?: ActionExecutorDeps['internalTaskAction'];
  sessionTranscriptGet?: ActionExecutorDeps['sessionTranscriptGet'];
  originalCommittedRevision?: string;
  noDefaultAgent?: boolean;
  workspaceScm?: Parameters<typeof createCoordinatorWorkspaceResolver>[0]['scm'];
  homeReadConnection?: HomeReadConnection;
  beforeWorkflowStorage?: (operation: Parameters<Parameters<typeof createWorkflowAccountRunActionOwner>[0]['storage']['execute']>[0]) => void;
  readPluginWorkflows?: Parameters<typeof createWorkflowAccountRunActionOwner>[0]['readPluginWorkflows'];
  contributedActions?: readonly ActionDefinitionV1[];
  invokeContributedAction?: ActionExecutorDeps['invokeContributedAction'];
  machineCommandRun?: ActionExecutorDeps['machineCommandRun'];
  bypassCommandApprovals?: boolean;
  prepareWorkspace?: Parameters<typeof createWorkflowAccountRunActionOwner>[0]['prepareWorkspace'];
  reviewSessionAccess?: (observation: number) => boolean;
  freshSessionId?: string | (() => string);
  readTryItView?: Parameters<typeof materializeWorkflowSessionReview>[0]['readTryItView'];
  sessionInputEnqueue?: typeof enqueueWorkflowSessionInput;
  observeSessionInput?: typeof observeWorkflowSessionInputResult;
  originSessionInput?: Parameters<typeof createWorkflowSessionStepExecutor>[0]['originSessionInput'];
  onFreshSessionStart?: (launch: unknown) => void;
  onFreshSessionCreated?: (sessionId: string, creationKey: string, modelId: string | undefined) => void;
  machineAdmission?: ActionExecutorContext['machineAdmission'];
  workflowRunAccess?: (runId: string) => 'owner' | 'view';
  useWorkflowActionIngress?: true;
  accountId?: string;
  actionAutomations?: ActionExecutorDeps['actionAutomations'];
  nativeDetachedRuns?: Pick<ActionExecutorDeps, 'executionRunStart' | 'executionRunGet'>;
  observeNativeRun?: NonNullable<Parameters<typeof createWorkflowCoordinator>[0]['action']>['observeRun'];
  projectDirectory?: string;
  additionalEngine?: string;
  admitNativeRun?: NonNullable<ActionExecutorDeps['executionRunStart']>;
  deepSecEngine?: ReviewEngineListItem;
  savedDefinition?: Parameters<typeof createWorkflowAccountRunActionOwner>[0]['definitions']['get'];
  requesterWorkAttributionV1?: ActionExecutorContext['requesterWorkAttributionV1'];
  createReviewPermissionRequestStore?: (invocationKey: string) => unknown;
  observeNativeStart?: (
    ...args: [...Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>, runId: string]
  ) => Promise<void>;
};

/** Only native execution/session transports and persistent network reads are faked.
 * Admission, role selection, reference binding, both leaf adapters, Action
 * preparation/completion, loop bookkeeping and result decoding remain real. */
export function harness(fixtures: Fixtures = {}) {
  const accountId = fixtures.accountId ?? 'account';
  const serverId = fixtures.serverId ?? 'home';
  const workspace = fixtures.projectDirectory
    ? { ...defaultWorkspace, directory: fixtures.projectDirectory, checkoutRootPath: fixtures.projectDirectory }
    : defaultWorkspace;
  // Artifact storage and the admitted Home aggregate read are boundaries. The
  // real Review record port owns start, coverage projection and settlement.
  const reviewRecords = createInMemoryReviewRecordPortV1({
    beforeCreate: () => {
      if (fixtures.reviewCreateFailure) throw createActionExecuteFailureError(fixtures.reviewCreateFailure);
    },
    afterCreate: fixtures.onReviewCreated,
  });
  const aggregateReads: string[] = [];
  let store = createInMemoryWorkflowCoordinatorStore();
  const snapshots = new Map<string, string>();
  const retainSnapshot = (runId: string, snapshot: Awaited<ReturnType<typeof accepted>>) => snapshots.set(runId,
    serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: snapshot })));
  const openRetainedSnapshot = (runId: string) => {
    const retained = snapshots.get(runId);
    if (!retained) throw new Error('Missing admitted Workflow');
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(retained) });
    if (opened.kind !== 'available') throw new Error('Admitted Workflow unavailable');
    return opened.content;
  };
  const keyCensus = (runId: string) => WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: accountId, visibleTeamId: null,
    encryptionMode: 'plain', access: fixtures.workflowRunAccess?.(runId) ?? 'owner', ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] });
  const managedCreations = new Map<string, string>();
  // The in-memory coordinator rows have no place for a running step's published value.
  const provisionalResults = new Map<string, WorkflowJsonValue>();
  const readStoredRow = async (recordId: string) => {
    const row = await store.readInvocationBindingRow(recordId);
    const provisionalResult = provisionalResults.get(recordId);
    return row && provisionalResult !== undefined && row.index.lifecycle === 'running'
      ? { ...row, progress: { ...row.progress, provisionalResult } } : row;
  };
  const progressBinding = (index: Readonly<{ id: string; runId: string; sequence: string; parentRecordId: string | null; memberOrdinal: string; attempt: string }>) => ({
    v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId: index.runId, recordId: index.id, sequence: index.sequence,
    parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt });
  const terminalWorkflows = new Map<string, Awaited<ReturnType<ReturnType<typeof createWorkflowCoordinator>['run']>>>();
  const activeRuns = new Map<string, ActiveAutomationRun>();
  const runSummary = (runId: string) => WorkflowRunSummaryV1Schema.parse({ id: runId, sourceArtifactId: null, ownerAccountId: accountId, visibleTeamId: null,
    attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
    origin: { kind: 'direct' }, state: store.list().some(row => row.runId === runId && row.lifecycle === 'waiting_for_approval')
      ? 'paused' : terminalWorkflows.get(runId)?.state ?? 'running', revision: 1, machineId: managedCreations.has(runId) ? openRetainedSnapshot(runId).machineId : workspace.machineId,
    workflowCustodyState: 'pending', originDeliveryAckRevision: null,
    availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  type RunStorage = Parameters<typeof createWorkflowAccountRunActionOwner>[0]['storage'];
  const executeHomeStorage: RunStorage['execute'] = async operation => {
      fixtures.beforeWorkflowStorage?.(operation);
      if (operation.operation === 'admit') {
        snapshots.set(String(operation.runId), String(operation.acceptedEnvelope));
        const managed = WorkflowRunStartRequestV1Schema.shape.managedCreation.parse(operation.managedCreation);
        if (managed) managedCreations.set(String(operation.runId), managed.managedId);
        return { kind: 'created', run: runSummary(String(operation.runId)) };
      }
      if (operation.operation === 'cancel') {
        const runId = String(operation.runId);
        const run = runSummary(runId);
        const claim = activeRuns.get(runId);
        if (!claim || operation.expectedRevision !== run.revision) {
          throw Object.assign(new Error('currentness_conflict'), { code: 'currentness_conflict' });
        }
        // Home storage boundary delivers the targeted wake to the actual worker invalidation owner.
        const machineId = workspace.machineId;
        invalidateActiveAutomationRun({ active: claim, machineId, update: UpdateSchema.parse({
          id: 'stop-wake', seq: 2, createdAt: 1,
          body: { t: 'automation-run-updated', runId, automationId: null, state: 'running', machineId,
            targetMachineId: machineId, attempt: claim.attempt, scheduledAt: 1, updatedAt: 1, workflowControl: 'cancel_requested' },
        }) });
        return { run, intent: 'cancel_requested' };
      }
      if (operation.operation === 'invocations.list') {
        const runId = z.string().parse(operation.runId);
        const rows = await Promise.all(store.list().filter(row => row.runId === runId
          && (!Array.isArray(operation.lifecycles) || operation.lifecycles.includes(row.lifecycle)))
          .map(row => store.readInvocationBindingRow(row.recordId)));
        const root = await store.readInvocationBindingRow(workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 }));
        if (root && !rows.some(row => row?.index.id === root.index.id)) rows.unshift(root);
        const parentRecordIds = Array.isArray(operation.parentRecordIds) ? new Set(operation.parentRecordIds.map(String)) : undefined;
        // The storage selection contract: one exact record, one parent's members, one member slot or a batch of parents.
        const selected = rows.flatMap(row => row && (operation.invocationId === undefined || row.index.id === operation.invocationId)
          && (operation.parentRecordId === undefined || row.index.parentRecordId === operation.parentRecordId)
          && (operation.memberOrdinal === undefined || row.index.memberOrdinal === operation.memberOrdinal)
          && (!parentRecordIds || row.index.parentRecordId !== null && parentRecordIds.has(row.index.parentRecordId)) ? [row] : []);
        return { invocations: selected.map(row => row.index), parentRevision: 1,
          ...(operation.progressEnvelopes === true ? { keyCensus: keyCensus(runId), progressEnvelopesByInvocationId: Object.fromEntries(selected.map(row => [
            row.index.id, serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
              binding: { v: 1, purpose: 'invocation_progress', accountId, runId: row.index.runId,
                recordId: row.index.id, sequence: row.index.sequence, parentRecordId: row.index.parentRecordId,
                memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt }, progress: row.progress })),
          ])) } : {}) };
      }
      if (operation.operation === 'invocations.get') {
        const row = await readStoredRow(String(operation.invocationId));
        if (!row || row.index.runId !== operation.runId) throw new Error('unexpected_invocation_read');
        return { invocation: { index: row.index, parentRevision: 1,
          contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
            binding: progressBinding(row.index), progress: row.progress })) } };
      }
      if (operation.operation === 'invocations.publish_draft') {
        const record = store.list().find(row => row.recordId === operation.invocationId && row.runId === operation.runId);
        if (!record || record.lifecycle !== 'running' || record.contentRevision !== operation.expectedContentRevision) {
          throw Object.assign(new Error('currentness_conflict'), { code: 'currentness_conflict' });
        }
        const row = (await readStoredRow(record.recordId))!;
        const contentEnvelope = String(operation.contentEnvelope);
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: progressBinding(row.index),
          envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope) });
        if (opened.kind !== 'available' || opened.content.provisionalResult === undefined) throw new Error('Missing published value');
        await store.commitFact({ key: record.key, lifecycle: 'running' });
        provisionalResults.set(record.recordId, opened.content.provisionalResult);
        return { invocation: { index: (await readStoredRow(record.recordId))!.index, contentEnvelope }, parentRevision: 1 };
      }
      const retained = snapshots.get(String(operation.runId));
      if (operation.operation === 'get' && !retained && operation.prepareAdmission) {
        return { run: null, keyCensus: keyCensus(String(operation.runId)) };
      }
      if (operation.operation === 'get' && !retained) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      if (operation.operation !== 'get' || !retained) throw new Error('unexpected_run_read');
      const runId = String(operation.runId);
      const finalResult = terminalWorkflows.get(runId)?.finalResult;
      return { run: runSummary(runId),
        acceptedEnvelope: retained,
        managedCreationId: managedCreations.get(runId) ?? null,
        checkpointEnvelope: null,
        resultEnvelope: finalResult ? serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'final_result', accountId, runId }, finalResult,
        })) : null,
        keyCensus: keyCensus(runId) };
    };
  const runStorage: RunStorage = { execute: (operation, options) =>
    readWorkflowRunStorageAfterReconnect(fixtures.homeReadConnection, options?.signal, operation,
      () => executeHomeStorage(operation, options)) };
  const readReplayContext = createWorkflowActionReplayStartContextReader(
    createWorkflowActionAdmissionReader({ nativeAccountId: accountId, storage: runStorage,
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    }),
    async execution => context(execution),
  );
  const runOwner = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
    prepareWorkspace: fixtures.prepareWorkspace ?? (async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: { ...projectTarget, checkoutRootPath: projectTarget.directory } } })),
    randomBytes: () => { throw new Error('plain_account_needs_no_keys'); },
    definitions: { get: fixtures.savedDefinition ?? (async () => { throw new Error('unexpected_definition_read'); }) },
    resolveRunReportPolicy: async () => ({ preset: 'important' }),
    readPluginWorkflows: fixtures.readPluginWorkflows,
    resolveMaterializationContext: async (_args, target) => ({
      roleSelection: fixtures.noDefaultAgent ? {} : { defaultEngine: { agentTargetKey: engine },
        availableAgentTargetKeys: [engine, otherEngine, ...(fixtures.additionalEngine ? [fixtures.additionalEngine] : [])] },
      effects: {
        readScheduledRoleManagedDefaults: fixtures.readWorkflowManagedDefaults,
        resolveTargetAvailability: fixtures.machineMaterialization
          ? (await fixtures.machineMaterialization(target)).effects.resolveTargetAvailability : async () => true,
        resolveSessionTarget: async value => value && typeof value === 'object'
          && 'serverId' in value && value.serverId === serverId
          && 'sessionId' in value && typeof value.sessionId === 'string'
          ? { address: { serverId: value.serverId, sessionId: value.sessionId }, machineId: workspace.machineId } : null,
        readActionContract: async id => {
          const parsed = ActionIdSchema.safeParse(id);
          if (parsed.success) return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(parsed.data)));
          const action = fixtures.contributedActions?.find(definition => definition.id === id);
          return action ? freezeWorkflowActionContractV1(action) : null;
        },
      },
    }),
    storage: runStorage,
  });
  const unexpectedDefinitionAccess = async (): Promise<never> => { throw new Error('Unexpected Workflow definition access'); };
  const workflowActionIngress = fixtures.useWorkflowActionIngress && createWorkflowActionExecutor({
    isWorkflowFeatureEnabled: () => true,
    runs: runOwner,
    definitions: createWorkflowDefinitionActions({
      artifactStore: { list: unexpectedDefinitionAccess, read: unexpectedDefinitionAccess,
        create: unexpectedDefinitionAccess, update: unexpectedDefinitionAccess, delete: unexpectedDefinitionAccess },
      encodeListCursor: row => row.artifactId,
      assertDefinitionWriteAllowed: unexpectedDefinitionAccess,
    }),
  });

  const events: string[] = [];
  const nativeRuns = new Map<string, NativeRun>();
  const launches: { sessionId: string | null | undefined; request: Record<string, unknown>;
    options?: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2] }[] = [];
  const notifications: unknown[] = [];
  const goals: unknown[] = [];
  let goalReceiptWrites = 0;
  let goalMetadata: Record<string, unknown> = { machineId: 'machine', path: '/repo',
    runtimeDescriptorV1: { v: 1, agentId: 'custom-acp', agent: { definitionId: 'configured-test' } },
    acpConfiguredBackendV1: { v: 1, updatedAt: 1, backendId: 'configured-test', title: 'Configured Agent' } };
  const readReviewRound: ReadGoalReviewRound = fixtures.readGoalReviewRound
    ?? (async address => ({ address, admitted: false, reason: 'review_not_found' }));
  let goalRuntimeOpened = false;
  const nativeGoalCalls: string[] = [];
  const nativeCompletion = { status: 'unsupported', ok: false, error: 'claude_goal_mutation_unsupported',
    errorCode: 'claude_goal_mutation_unsupported' };
  const nativeGoalRpc = new RpcHandlerManager({ scopePrefix: 'origin', encryptionMode: 'plain', logger: () => {} });
  const mergeNative = (status: 'active' | 'complete' | null) => {
    const workState = readSessionWorkStateV1FromMetadata(goalMetadata);
    const goal = readSessionWorkStatePrimaryGoalV1(workState);
    if (!workState || !goal) throw new Error('Missing native Goal');
    const now = Date.now();
    goalMetadata = mergeSessionWorkStateMetadataV1({ metadata: goalMetadata,
      nextOwned: { ...workState, updatedAt: now,
        items: status ? [{ ...goal, status, updatedAt: now, ...(status === 'complete' ? { completedAt: now } : {}) }] : [] },
      ownedItemIds: [goal.id],
    });
  };
  if (fixtures.nativeGoal) registerSessionControlHandlers(nativeGoalRpc, {
    getSessionMetadata: () => goalMetadata as Metadata,
    goalConditionWriter: {
      canWriteOwnerMetadata: () => true,
      canWriteGoalConditions: () => true,
      updateGoalConditions: async request => {
        const saved = 'metReviewConditionIds' in request
          ? completeSessionGoalWithReviewsV1(goalMetadata, request.expectedRevision, request.metReviewConditionIds, Date.now())
          : 'completeByPerson' in request
            ? completeSessionGoalByPersonV1(goalMetadata, request.expectedRevision, Date.now())
            : writeSessionGoalConditionFieldsV1(goalMetadata, request, Date.now());
        if (!saved.ok) return saved;
        goalMetadata = saved.metadata;
        return { workState: saved.workState };
      },
    },
    sessionRuntimeControls: {
      prepareNativeGoalOwner: fixtures.prepareNativeGoalOwner,
      refreshGoal: async () => {},
      setGoal: async (_objective, options) => {
        const errorCode = options?.checkCurrentGoal?.();
        if (errorCode) return { ok: false, error: errorCode, errorCode };
        nativeGoalCalls.push('set');
        if (fixtures.nativeGoal?.kind === 'claude') return nativeCompletion;
        mergeNative('complete');
        return undefined;
      },
      clearGoal: async options => {
        expect(options).toMatchObject({ keepsFinishedGoal: expect.objectContaining({
          id: readSessionWorkStatePrimaryGoalV1(readSessionWorkStateV1FromMetadata(goalMetadata))?.id,
        }) });
        nativeGoalCalls.push('clear');
        if (fixtures.nativeGoal?.clearFails) return { ok: false, errorCode: 'native_clear_failed', error: 'native_clear_failed' };
        if (!options?.keepsFinishedGoal) mergeNative(null);
        return undefined;
      },
    },
  });
  const goalControl = async (
    operation: 'get' | 'set',
    request?: SessionGoalSetRequestV1,
    executionAuthority: ActionExecutorContext['authority'] = 'present_user',
    actionContext?: ActionExecutorContext,
  ) => {
    const guardedCompletion = request?.status === 'complete'
      && readSessionWorkStateV1FromMetadata(goalMetadata)?.items.some(item => item.kind === 'goal' && item.conditions?.length);
    const writesConditionMetadata = !!request?.conditionAnswer || (request?.conditions !== undefined && request.objective === undefined);
    const usesMetadataCas = guardedCompletion || writesConditionMetadata;
    const get = usesMetadataCas ? vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (!url.endsWith('/v1/account/encryption/currentness')) throw new Error(`Unexpected Goal read: ${url}`);
      return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 1 } };
    }) : undefined;
    const patch = usesMetadataCas ? vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
      if (!url.endsWith('/v2/sessions/origin')) throw new Error(`Unexpected Goal update: ${url}`);
      const update = SessionMetadataTuplePatchV1Schema.parse(body);
      if (update.mode !== 'owner_migration' && update.mode !== 'owner') {
        throw new Error(`Unexpected Goal update mode: ${update.mode}`);
      }
      const tuple = update.mode === 'owner_migration' ? update.target : update;
      if (tuple.ownerMetadata.t !== 'plain') throw new Error('Expected plain Goal owner metadata');
      goalMetadata = projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: JSON.parse(tuple.sharedMetadata.ciphertext), ownerMetadata: tuple.ownerMetadata.v,
      });
      return { status: 200, data: { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: 2 }, agentState: { version: 1 } } };
    }) : undefined;
    try {
      return await routeSessionGoalControl({
        token: credentials.token, credentials, sessionId: 'origin',
        rawSession: createSessionRecordFixture({ id: 'origin', active: goalRuntimeOpened, machineId: 'machine', path: '/repo',
          encryptionMode: 'plain', metadata: JSON.stringify(goalMetadata), metadataVersion: 1 }),
        metadata: goalMetadata, currentMachineId: 'machine', operation, executionAuthority,
        ...(request ? { request, readReviewRound } : {}),
        ...(request?.conditionAnswer ? { conditionAnswerAccountId: 'person' } : {}),
        ...(fixtures.nativeGoal ? { resolveAdapter: async () => ({
          getGoal: async () => ({ nativeGoalOwner: true, workState: readSessionWorkStateV1FromMetadata(goalMetadata) }),
          setGoal: async () => { nativeGoalCalls.push('set'); return nativeCompletion; },
        }) } : {}),
        callLiveSessionRpc: async () => {
          if (!goalRuntimeOpened) throw new Error('inactive Session has no RPC');
          const method = operation === 'get' ? SESSION_RPC_METHODS.SESSION_GOAL_GET
            : request?.expectedRevision !== undefined ? SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT
              : SESSION_RPC_METHODS.SESSION_GOAL_SET;
          return await nativeGoalRpc.invokeLocal(method, request ?? {}, {
            verifiedPeerAuthority: executionAuthority === 'present_user' ? 'present_user' : 'account_automation',
            ...(actionContext?.actionCaller?.kind === 'session' ? { localActionContext: actionContext } : {}),
          });
        },
        stageWorkStateMutation: async ({ op }) => {
          if (op.kind === 'set' && op.goalEdit) {
            const candidate = SessionWorkStateV1Schema.parse(op.value);
            const settled = settleSessionGoalEditV1(goalMetadata, op.goalEdit,
              (current, edit) => rebaseSessionWorkStateGoalConditionsV1(candidate, current, { edit }));
            goalMetadata = settled.metadata;
            return settled.result;
          }
          goalMetadata = { ...goalMetadata, sessionWorkStateV1: op.kind === 'set' ? op.value : null };
          return undefined;
        },
      });
    } finally { get?.mockRestore(); patch?.mockRestore(); }
  };
  const removedTriggers: unknown[] = [];
  const reviewReads: string[] = [];
  const reviewInventoryReads: Parameters<NonNullable<ActionExecutorDeps['reviewEnginesList']>>[0][] = [];
  const commentReads: { actionId: string; commentId?: string }[] = [];
  const sessionTargets: string[] = [];
  const scmRequests: unknown[] = [];
  const openPullRequest = createSessionBoundScmAction({ token: credentials.token, credentials, sessionId: 'origin' }, {
    callMachineAction: async ({ method, request }) => {
      expect(method).toBe(RPC_METHODS.SCM_PULL_REQUEST_OPEN_OR_REUSE);
      scmRequests.push(request);
      events.push('open-pr');
      return { success: true, result: 'created', nextAction: { kind: 'none' }, pullRequest: {
        number: 1, title: 'PR', url: 'https://example.test/pr/1', state: 'open',
        provider: { id: 'fixture', kind: 'github', displayName: 'Fixture', baseUrl: 'https://example.test', nameWithOwner: 'acme/repo' },
        baseBranch: 'main', headBranch: 'feature',
        ...(fixtures.openedPullRequestHead ? { headSha: fixtures.openedPullRequestHead } : {}),
      } };
    },
    isMachineActionServerScopeCurrent: async () => true,
    invokeSessionPullRequestBinding: fixtures.attachPullRequest ?? (async () => { throw new Error('Unexpected PR attachment'); }),
    normalizeStringValue: value => typeof value === 'string' && value.trim() ? value.trim() : null,
    readCurrentMachineControlIdentity: async () => { throw new Error('PR uses the bound Machine'); },
    readTransportSessionOwnerMetadata: () => { throw new Error('PR uses the bound workspace'); },
    resolveServerRequestHeaders: () => null,
    resolveTransportForSession: async () => { throw new Error('PR uses the bound workspace'); },
  });
  let checkIndex = 0;
  let sessionStep: Parameters<WorkflowStepExecutor>[0] | undefined;
  const sessionSteps = new Map<string, Parameters<WorkflowStepExecutor>[0]>();
  const sessionInputs: { sessionId: string; stepId: string; text: string }[] = [];
  const pendingVerification = new Map<string, ReviewVerificationScopeV1>();
  const sentMessages: { sessionId: string; message: string }[] = [];
  /** The permission each message asks of the Session it is sent to. */
  const sentPermissions: unknown[] = [];
  let enqueueIndex = 0;
  let sessionAccessObservations = 0;
  const listContributedActionDefinitions = () => fixtures.contributedActions ?? [];
  const nativeDeps: Partial<ActionExecutorDeps> = {
    reviewRecords: () => reviewRecords,
    readReviewManagedDefaults: fixtures.readReviewManagedDefaults,
    ...(fixtures.actionAutomations ? { actionAutomations: fixtures.actionAutomations } : fixtures.deepSecEngine ? { actionAutomations: {
      select: async () => ({ status: 'ready' as const, subjects: [], before: [], after: [] }),
      settle: async () => {},
    } } : {}),
    ...(fixtures.deploymentAction ? { deploymentAction: fixtures.deploymentAction,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(fixtures.deploymentAction) } : {}),
    internalTaskAction: fixtures.internalTaskAction,
    appShellAction: fixtures.appShellAction,
    sessionList: fixtures.sessionList,
    sessionActivityGet: fixtures.sessionActivityGet,
    ...(fixtures.machineCommandRun ? { machineCommandRun: fixtures.machineCommandRun } : {}),
    sessionTranscriptGet: fixtures.sessionTranscriptGet,
    ...(fixtures.invokeContributedAction ? {
      listContributedActionDefinitions,
      readContributedActionSchemas: createCommittedContributedActionSchemaReader(listContributedActionDefinitions),
      invokeContributedAction: fixtures.invokeContributedAction,
    } : {}),
    ...(fixtures.approvalsCreate ? { approvalsCreate: fixtures.approvalsCreate } : {}),
    ...(fixtures.readApprovalProfile ? { readApprovalProfile: fixtures.readApprovalProfile } : {}),
    ...(fixtures.approvalsGet ? { approvalsGet: fixtures.approvalsGet } : {}),
    ...(fixtures.approvalsUpdate ? { approvalsUpdate: fixtures.approvalsUpdate,
      isApprovalExecutionOriginCurrent: async () => true, resolveAgentStartContext: readReplayContext } : {}),
    ...(fixtures.homeDomainAction ? { homeDomainAction: fixtures.homeDomainAction } : {}),
    ...(fixtures.reviewCounts ? {
      homeDomainAction: async ({ actionId, input }: Parameters<NonNullable<ActionExecutorDeps['homeDomainAction']>>[0]) => {
        if (actionId !== 'review.get') throw new Error('Unexpected Home aggregate Action');
        const reviewId = String((input as { reviewId: string }).reviewId);
        const metadata = reviewRecords.readMetadata(reviewId);
        if (!metadata) throw new Error('Review not admitted');
        const counts = typeof fixtures.reviewCounts === 'function' ? fixtures.reviewCounts() : fixtures.reviewCounts!;
        aggregateReads.push(reviewId);
        return { review: { ...metadata, reviewId, createdAt: 1, updatedAt: 2, counts },
          human: { reviewId, roundOrdinal: metadata.currentRoundOrdinal, requests: fixtures.reviewRequests ?? [], verdicts: fixtures.reviewVerdicts ?? [],
            needsYou: projectReviewNeedsYouV1({ reviewId, roundOrdinal: metadata.currentRoundOrdinal,
              actorAccountId: accountId, canRead: true, canDecide: true,
              pendingDecisionCount: counts.needsDecision,
              // This transport fixture resolves the Account principal as the human service does.
              requests: (fixtures.reviewRequests ?? []).map(request => ({ roundOrdinal: request.roundOrdinal, required: request.required,
                eligibleAccountIds: request.principal.kind === 'account' ? [request.principal.accountId] : [] })),
              verdicts: fixtures.reviewVerdicts ?? [] }) } };
      },
    } : {}),
    ...(fixtures.discussionRead ? { discussionAction: fixtures.discussionRead } : {}),
    resolveSessionReference: async ({ sessionId }) => sessionId
      ? { kind: 'unique', address: { serverId, sessionId } } : { kind: 'none' },
    readActionsSettings: () => fixtures.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1 }),
    executionRunCheckProtocolV2: fixtures.readExecutionProtocol ?? (async () => ({ ok: true })),
    executionRunStart: async (sessionId, request, options) => {
      if (request.intent === 'review' && fixtures.detachedReviewerStartFailure) {
        expect(sessionId).toBeNull();
        return fixtures.detachedReviewerStartFailure;
      }
      if (request.intent === 'review' && fixtures.reviewerStartRefusal) {
        return { ok: false, code: fixtures.reviewerStartRefusal,
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
      }
      if (request.intent === 'review' && fixtures.reviewLaunchFailureAgentId
        && areSameAgentRoutingIdentity(readBackendTargetRefV2(request.backendTarget).backendId, fixtures.reviewLaunchFailureAgentId)) {
        // The native start boundary returns a typed pre-creation refusal;
        // arbitrary thrown error codes are intentionally normalized upstream.
        return { ok: false, code: 'execution_run_target_unavailable',
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
      }
      let runId = `native-${launches.length}`;
      launches.push({ sessionId, request, ...(options ? { options } : {}) });
      if (fixtures.nativeDetachedRuns?.executionRunStart && (fixtures.deepSecEngine
        ? request.intent === 'review' && buildBackendTargetKeyV2(request.backendTarget) === fixtures.deepSecEngine.engineId
        : sessionId === null)) {
        return await fixtures.nativeDetachedRuns.executionRunStart(sessionId, request, options);
      }
      if (fixtures.admitNativeRun) {
        const admitted = await fixtures.admitNativeRun(sessionId, request, options);
        if (!admitted || typeof admitted !== 'object' || !('runId' in admitted) || typeof admitted.runId !== 'string') return admitted;
        runId = admitted.runId;
      }
      if (fixtures.nativeGoal?.opens) goalRuntimeOpened = true;
      await fixtures.observeNativeStart?.(sessionId, request, options, runId);
      let value: JsonValue = 'native result';
      const instructions = typeof request.instructions === 'string' ? request.instructions : '';
      if (request.intent === 'agent') {
        if (fixtures.agentResult !== undefined) {
          value = fixtures.agentResult;
        } else if (instructions.includes('Before this goal') || instructions.includes('Is this change ready')) {
          events.push('second-opinion');
          value = { verdict: fixtures.opinion ?? 'agree', confidence: 0.8, risks: [], missingEvidence: [], nextStep: 'review',
            ...(fixtures.opinionConditionAnswers ? { conditionAnswers: fixtures.opinionConditionAnswers } : {}) };
        } else if (instructions.includes('Return a document explaining')) {
          events.push('synthesis'); value = { document: 'A plan', proposal: { invalid: true } };
        } else if (instructions.includes('do these commands still measure the same thing')) {
          value = { answers: [{ conditionId: 'measurement-basis', status: 'met', reason: 'Same workload' }] };
        } else if (instructions.includes('Draft a read-only plan')) {
          value = 'native result';
        } else if (instructions.includes('Rule only on disputed')) {
          events.push('judge'); value = { verdicts: fixtures.judgeVerdicts ?? [] };
        } else {
          events.push('check'); value = fixtures.checks?.[checkIndex++] ?? { verdict: 'converged' };
        }
      } else events.push(String(request.intent));
      const decoded = fixtures.rawAgentOutput && request.intent === 'agent' ? AgentProfile.onBoundedComplete({
        start: { sessionId: null, runId, callId: `call-${runId}`, sidechainId: `sidechain-${runId}`,
          intent: 'agent', backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions, resultContract: ExecutionRunResultContractV1Schema.parse(request.resultContract),
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived',
          ioMode: 'request_response', startedAtMs: 1 },
        rawText: fixtures.rawAgentOutput(value), finishedAtMs: 2,
      }) : undefined;
      nativeRuns.set(runId, { localInputId: typeof request.localInputId === 'string' ? request.localInputId : '',
        value: decoded ? StrictJsonValueSchema.parse(decoded.toolResultOutput) : value,
        ...(decoded ? { failed: decoded.status === 'failed' } : {}),
        intent: typeof request.intent === 'string' ? request.intent : 'agent' });
      return { runId, callId: `call-${runId}`, sidechainId: `sidechain-${runId}` };
    },
    executionRunGet: async (_sessionId, input, options) => {
      const run = nativeRuns.get(input.runId);
      if (!run && fixtures.nativeDetachedRuns?.executionRunGet) {
        return await fixtures.nativeDetachedRuns.executionRunGet(_sessionId, input, options);
      }
      if (!run) throw new Error('Missing native run');
      return { run: { runId: input.runId, callId: `call-${input.runId}`, sidechainId: `sidechain-${input.runId}`,
        intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'workspace_write',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1,
        inputTurns: { occurrenceId: `occurrence-${input.runId}`, last: {
          turnId: `turn-${run.localInputId}`, inputIds: [run.localInputId], state: run.failed ? 'failed' : 'completed',
          ...(!run.failed ? { result: { kind: typeof run.value === 'string' ? 'text' : 'json', value: run.value } } : {}),
        } } } };
    },
    ...(fixtures.startWalkthrough ? { executionRunAction: async (_sessionId, { actionId, input }) => {
      if (actionId !== 'review.walkthrough') throw new Error(`Unexpected Run Action: ${actionId}`);
      return fixtures.startWalkthrough!(ReviewWalkthroughRequestSchema.parse(input));
    } } satisfies Pick<ActionExecutorDeps, 'executionRunAction'> : {}),
    reviewEnginesList: async request => {
      reviewInventoryReads.push(request);
      if (fixtures.reviewCatalogRefusal) throw createActionExecuteFailureError({ ok: false,
        errorCode: 'ACP_CATALOG_UNAVAILABLE', error: 'ACP_CATALOG_UNAVAILABLE',
        failureCause: { phase: 'acp_catalog.snapshot.source_stale', errorClass: 'Error', errorCode: 'ACP_CATALOG_UNAVAILABLE',
          nativeErrorReason: 'source-stale', httpStatus: null } });
      return { items: [...(fixtures.deepSecEngine ? [fixtures.deepSecEngine] : []), ...[engine, otherEngine, ...(fixtures.additionalEngine ? [fixtures.additionalEngine] : [])].map((value) => ({
        value, engineId: value, label: value, enabled: true, capabilities: {
          structuredNarration: fixtures.startWalkthrough !== undefined,
          ...(fixtures.sessionTranscriptGet ? { sessionTranscript: true } : {}),
        } }))] } satisfies { items: ReviewEngineListItem[] };
    },
    agentsBackendsList: async () => ({ items: [engine, otherEngine, ...(fixtures.additionalEngine ? [fixtures.additionalEngine] : [])].map((targetKey) => ({ targetKey, label: targetKey, enabled: true })) }),
    sessionUserActionAnswer: fixtures.sessionUserActionAnswer,
    sessionStatusGet: async ({ sessionId, context }) => {
      if (sessionId === 'origin' && fixtures.sourceMetadata?.sessionStartSettingsV1) {
        context?.captureReviewSessionStartSettings?.(fixtures.sourceMetadata.sessionStartSettingsV1.automaticFixRounds);
      }
      return { session: { id: sessionId, title: 'Selected reviewer', createdAt: 1, updatedAt: 1,
        active: true, activeAt: 1, encryption: null, path: workspace.directory, machineId: workspace.machineId },
        ...(fixtures.triggeringPendingRequest ? { triggeringPendingRequest: fixtures.triggeringPendingRequest } : {}) };
    },
    reviewCommentAction: Object.assign(async ({ actionId, input, reviewCommentPrincipal }: Parameters<NonNullable<ActionExecutorDeps['reviewCommentAction']>>[0]) => {
      if (fixtures.requireReviewWorkflowReadProof && actionId === 'reviews.comments.list'
        && !reviewCommentPrincipal?.workflowScope) {
        return { ok: false, errorCode: 'review_comment_permission_denied', error: 'The shared host requires the exact Workflow invocation' };
      }
      if (actionId === 'reviews.comments.get') {
        const { commentId } = input as { commentId: string };
        commentReads.push({ actionId, commentId });
        const comment = fixtures.comments?.().find((entry) => entry.id === commentId);
        return comment ? { comment } : { ok: false, errorCode: 'review_comment_not_found', error: 'review_comment_not_found' };
      }
      if (actionId !== 'reviews.comments.list') {
        events.push(actionId);
        if (!fixtures.commentWrite) throw new Error('Unexpected canonical comment write');
        return fixtures.commentWrite(actionId, input, reviewCommentPrincipal);
      }
      const request = input as { limit?: number; cursor?: string; sessionId?: string };
      commentReads.push({ actionId });
      if (request.sessionId) reviewReads.push(request.sessionId);
      const comments = fixtures.comments?.() ?? [];
      const filtered = fixtures.useReviewCommentListFilters
        ? comments.filter(createReviewCommentListPredicate(ReviewCommentListActionRequestV1Schema.parse(input)))
        : comments;
      const offset = request.cursor ? Number(request.cursor) : 0;
      const limit = request.limit ?? 50;
      const items = filtered.slice(offset, offset + limit);
      events.push('comments'); return { items, cursor: offset + limit < filtered.length ? String(offset + limit) : null };
    }, {
      // The native HTTP boundary publishes findings through the batch transport.
      createBatch: async (items: readonly Pick<Parameters<NonNullable<ActionExecutorDeps['reviewCommentAction']>>[0], 'input'>[]) =>
        Promise.all(items.map(async ({ input }) => {
          if (!fixtures.commentWrite) throw new Error('Unexpected canonical comment batch');
          const result = ReviewCommentActionOutputSchemasV1['reviews.comments.create'].parse(
            await fixtures.commentWrite('reviews.comments.create', input),
          );
          return { ok: true as const, comment: result.comment, replayed: false };
        })),
    }),
    notificationsNotifyMe: async (input) => { notifications.push(input); return { attemptedChannels: 1, deliveredChannels: 1 }; },
    sessionSendMessage: async ({ sessionId, message, context }) => {
      sentMessages.push({ sessionId, message });
      sentPermissions.push(context?.actionCaller?.kind === 'workflowRun' ? context.actionCaller.authorization.admittedPermissionCeiling : undefined);
      return fixtures.messageRefusal ? { status: 'rejected', code: fixtures.messageRefusal }
        : { status: 'accepted', localId: `fix-${sentMessages.length}` };
    },
    sessionGoalSet: async (input) => {
      goals.push({ sessionId: input.sessionId, status: input.status });
      if (fixtures.completeGoalUnavailable && input.status === 'complete') {
        return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
      }
      if (fixtures.happierGoal || fixtures.nativeGoal) {
        expect(input.sessionId).toBe('origin');
        return await goalControl('set', SessionGoalSetRequestV1Schema.parse({
          objective: input.objective, status: input.status, tokenBudget: input.tokenBudget,
          expectedRevision: input.expectedRevision,
        }), input.context?.authority ?? 'account_automation', input.context);
      }
      return { ok: true };
    },
    workflowAction: Object.assign(async (args: Parameters<NonNullable<ActionExecutorDeps['workflowAction']>>[0]): ReturnType<NonNullable<ActionExecutorDeps['workflowAction']>> => {
      if (args.actionId === 'workflow.run.get') fixtures.onWorkflowRunRead?.(args.context.actionRequestId);
      if (args.actionId === 'workflow.run.invocations.list' && fixtures.readWorkflowAction) return fixtures.readWorkflowAction(args);
      if (args.actionId === 'workflow.run.start' || args.actionId === 'workflow.run.get' || args.actionId === 'workflow.run.cancel'
        || args.actionId === 'workflow.run.invocations.get' || args.actionId === 'workflow.run.invocations.publish_draft'
        || args.actionId === 'workflow.run.invocations.list') {
        return workflowActionIngress ? workflowActionIngress(args) : runOwner.execute(args);
      }
      if (args.actionId === WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1 && workflowActionIngress) {
        return workflowActionIngress(args);
      }
      if (fixtures.workflowAction) return fixtures.workflowAction(args);
      const { actionId, input } = args;
      if (actionId !== 'workflow.trigger.remove') throw new Error('Unexpected native Workflow Action');
      const removal = WorkflowTriggerRemoveRequestV1Schema.parse(input);
      if (fixtures.happierGoal) {
        expect(await goalControl('get')).toMatchObject({ nativeGoalOwner: false,
          workState: { items: [expect.objectContaining({ origin: 'happier', status: 'complete' })] } });
      }
      removedTriggers.push(removal); events.push('detach');
      return { set: { automationId: 'origin-automation', revision: 1, enabled: false, health: 'available', triggers: [] } };
    }, { prepareTriggerMutation: fixtures.workflowAction?.prepareTriggerMutation }),
    scmActionExecute: async (request) => {
      const { actionId, input } = request;
      if (fixtures.realReviewComparison && (actionId === 'scm.diffSummary.capture' || actionId === 'scm.status.snapshot')) {
        if (actionId === 'scm.diffSummary.capture') fixtures.observeReviewComparison?.(ScmComparisonCaptureInputSchema.parse(input), request.context);
        return executeScmActionOperation({
          actionId, input, workingDirectory: workspace.directory,
          readPullRequestComparisonPage: fixtures.readPullRequestComparisonPage,
          registry: createGitWorkflowWorkspaceTestDependencies().registry, authorizeSession: async id => id === 'origin' || id === undefined,
        });
      }
      if (actionId === 'scm.diffSummary.capture') {
        if (fixtures.scmComparison) return await fixtures.scmComparison(ScmComparisonCaptureActionInputSchema.parse(input));
        const capture = ScmComparisonCaptureInputSchema.parse(input);
        const source = capture.source ?? { kind: 'workingTree' as const };
        const id = capture.comparisonId ?? 'c'.repeat(64);
        return ScmComparisonCaptureOutputSchema.parse({ success: true, comparison: { id, source,
          repository: { rootPath: capture.cwd }, endpoints: {}, inventory: { state: 'complete',
          files: (typeof fixtures.emptyReviewComparison === 'function'
            ? await fixtures.emptyReviewComparison() : fixtures.emptyReviewComparison) ? [] : [{ path: 'a.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
          evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] }], reasons: [] } },
          metadata: { source, sourceKey: id } });
      }
      if (actionId === 'scm.log.list' && fixtures.scmHead) {
        const sha = fixtures.scmHead();
        return { success: true, entries: [{ sha, shortSha: sha.slice(0, 7), authorName: 'Agent',
          authorEmail: 'agent@example.test', timestamp: 1, subject: 'Fix', body: '' }] };
      }
      if (actionId === 'scm.remote.push' && fixtures.workspaceScm) return { success: true };
      if (actionId !== 'scm.pullRequest.openOrReuse') throw new Error(`Unexpected native SCM Action: ${actionId}`);
      return await openPullRequest(request);
    },
  };
  // This intentionally partial native-transport fixture fails loudly if a
  // built-in reaches a boundary not included in its recipe.
  const executor = createActionExecutor(nativeDeps as ActionExecutorDeps);
  const context = (params: Parameters<typeof buildWorkflowActionContext>[0] & { originSessionId?: string; role?: unknown;
    inputRoles?: NonNullable<ActionExecutorContext['agentStartContext']>['roles'] }): ActionExecutorContext => {
    const role = ResolvedRoleV1Schema.safeParse(params.role);
    return {
    ...buildWorkflowActionContext(params, fixtures.requesterWorkAttributionV1),
    ...(fixtures.machineAdmission ? { machineAdmission: fixtures.machineAdmission, verifyMachineAdmissionCurrent: async () => true } : {}),
    surface: 'agent', serverId, authority: 'account_automation', callerPermissionMode: params.authorization.admittedPermissionCeiling,
    ...(fixtures.actionsSettings ? { actionsSettings: fixtures.actionsSettings } : {}),
    ...(fixtures.bypassCommandApprovals ? { bypassApprovals: true } : {}),
    ...(fixtures.readApprovalProfile || fixtures.deepSecEngine || fixtures.appShellAction || fixtures.approvalsUpdate
      ? { serverIdentityId: 'home', runtimeAccountId: accountId } : {}),
    defaultSessionId: params.originSessionId ?? null,
    sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
    agentStartContext: { caller: { kind: 'originless', runId: params.runId, runDepth: params.workDepth ?? 0,
      ...(params.originSessionId ? { runOriginSessionId: params.originSessionId } : {}) },
      baseline: { machineId: workspace.machineId, directory: workspace.directory }, ledSubtreeSessionIds: [],
      callerPermissionCeiling: params.authorization.admittedPermissionCeiling,
      ...(params.authorization.callerLimits ? { callerLimits: params.authorization.callerLimits } : {}),
      roles: { ...params.inputRoles, ...(role.success ? { [role.data.roleId]: role.data } : {}) }, workDepthLimit: fixtures.workDepthLimit ?? 4 },
    executionRunTargetMachineId: workspace.machineId,
    externalActionTarget: { kind: 'machine', machineId: params.workspace?.machineId ?? workspace.machineId,
      project: { machineId: params.workspace?.machineId ?? workspace.machineId, directory: workspace.directory } },
  }; };
  const freshConversations = createProductionWorkflowConversationOwner({ machineId: workspace.machineId,
    createFreshConversation: async ({ selection, launch, workspace: selectedWorkspace, sessionStartBaseProvenance, creationKey }) => {
      if (fixtures.observeWorkerWorkspace && !launch) {
        fixtures.observeWorkerWorkspace(selectedWorkspace, sessionStartBaseProvenance);
        return { sessionId: fixtures.workSessionId!, ...selectedWorkspace };
      }
      if (fixtures.onFreshSessionStart) fixtures.onFreshSessionStart(launch);
      else {
        expect(launch).toMatchObject({ agentTarget, permissionMode: 'read-only',
          configuration: { workspaceWrites: 'deny' }, executionTarget: { serverId: 'home', machineId: 'machine' } });
        expect(selection.permissionMode).toBe('read-only');
      }
      const sessionId = typeof fixtures.freshSessionId === 'function' ? fixtures.freshSessionId() : fixtures.freshSessionId!;
      fixtures.onFreshSessionCreated?.(sessionId, creationKey, selection.modelSelection?.ref.modelId);
      return { sessionId, ...selectedWorkspace };
    },
    resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
    resolveExistingSessionConversation: async () => { throw new Error('Unexpected existing model Session'); },
  });
  const usesFreshModelConversation = (params: Parameters<WorkflowStepExecutor>[0]) =>
    fixtures.freshSessionId !== undefined && params.participant?.kind === 'model';
  const usesFreshOwnedConversation = (params: Parameters<WorkflowStepExecutor>[0]) =>
    (params.execution.conversation?.kind !== 'from_step' && usesFreshModelConversation(params))
    || (fixtures.freshSessionId !== undefined && params.execution.conversation?.kind === 'fresh')
    || (fixtures.observeWorkerWorkspace !== undefined && params.step.id === 'acquire-work-session');
  const session = createWorkflowSessionStepExecutor({ credentials, serverId, originSessionInput: fixtures.originSessionInput,
    readSavedAppFeatures: async ({ workspace: selectedWorkspace, signal }) => selectedWorkspace.machineId === workspace.machineId
      ? await readSavedAppFeatures(selectedWorkspace.directory, signal) : null,
    materializeReview: input => materializeWorkflowSessionReview({ ...input,
      context: context({ runId: input.params.runId, authorization: input.params.authorization }),
      comments: nativeDeps.reviewCommentAction!, workspace: { machineId: workspace.machineId, path: workspace.directory },
      readTryItView: fixtures.readTryItView,
      readTryItTurn: fixtures.readTryItTurn && (() => fixtures.readTryItTurn!(input)),
      agentId: 'session-agent', serverId: 'home',
    }),
    prepareConversation: async (params) => {
      fixtures.observeSessionStart?.(params);
      sessionStep = params;
      if (usesFreshOwnedConversation(params)) return freshConversations.prepare(params);
      const conversation = fixtures.workSessionId || fixtures.freshSessionId
        ? params.conversationBinding ?? params.execution.conversation : params.execution.conversation;
      const producer = (fixtures.workSessionId || fixtures.freshSessionId) && conversation?.kind === 'from_step'
        ? await params.producerBinding?.resolve(conversation.producer) : undefined;
      const execution = producer?.execution;
      const sessionId = execution?.kind === 'session' || execution?.kind === 'session_ready' ? execution.sessionId
        : conversation?.kind === 'existing_session' ? conversation.sessionId
          : conversation?.kind === 'fresh' && fixtures.workSessionId ? fixtures.workSessionId : 'origin';
      sessionTargets.push(sessionId);
      sessionSteps.set(sessionId, params);
      return { kind: 'workflow_session_conversation', existing: { sessionId, ...(fixtures.observeWorkerWorkspace || fixtures.freshSessionId || managedCreations.has(params.runId) ? params.workspace : workspace) },
        ...(params.execution.conversation?.kind === 'origin_session' ? { inputPath: 'origin_session' as const } : {}) };
    },

    materializeConversation: async (prepared, params) => {
      const fresh = usesFreshOwnedConversation(params);
      const sessionId = fresh ? (await freshConversations.materialize(prepared, params)).sessionId : prepared.existing?.sessionId ?? 'origin';
      if (fresh) { sessionTargets.push(sessionId); sessionSteps.set(sessionId, params); }
      return { sessionId, machineAdmissionTransport: async request => ({ status: 'accepted', localId: request.localId }) };
    },
    sessionInput: { enqueue: fixtures.sessionInputEnqueue ?? (async (request) => {
      if (request.reviewVerification) pendingVerification.set(request.sessionId, request.reviewVerification);
      return { status: 'accepted', localId: `pending-${enqueueIndex++}` };
    }),
      observe: async (request) => {
        const currentStep = sessionSteps.get(request.sessionId) ?? sessionStep;
        if (!currentStep) throw new Error('Missing native session input');
        const step = currentStep;
        sessionInputs.push({ sessionId: request.sessionId, stepId: step.step.id, text: step.input.text });
        events.push(step.step.id);
        if (fixtures.observeSessionInput) return fixtures.observeSessionInput(request);
        await request.onInputMaterialized?.(1);
        if (fixtures.sessionInputResult) return { ok: true, sessionId: request.sessionId, localId: request.localId,
          result: await fixtures.sessionInputResult(request.sessionId, request.localId, step.step.id) };
        const value = await fixtures.session?.(step.step.id, step.input, step) ?? 'session finished';
        const replyOutcome = fixtures.reply?.(request.sessionId, step.step.id);
        return { ok: true, sessionId: request.sessionId, localId: request.localId,
          ...(replyOutcome ? { replyOutcome } : {}),
          result: replyOutcome && replyOutcome.kind !== 'answer' ? { kind: 'fulfilled', outcome: replyOutcome }
            : { kind: 'final_text', text: typeof value === 'string' ? value : JSON.stringify(value) } };
      },
    },
  });
  const detachedRun = createWorkflowDetachedExecutionRunStepExecutor({ actionExecutor: executor, workDepth: 0,
    resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
    buildActionContext: context,
  });
  const readRunUsage = (runId: string) => {
    const usage = createWorkflowRunUsageAccumulatorV1();
    for (const row of store.list()) if (row.runId === runId) usage.add(row);
    return usage.read();
  };
  const { readRunControl } = fixtures;
  const coordinator = (projectWorkspace: WorkflowWorkspaceDescriptor = workspace, visibleTeamId?: string | null) => createWorkflowCoordinator({
    serverId,
    browserAccountId: accountId,
    ...(fixtures.createReviewPermissionRequestStore ? { createReviewPermissionRequestStore: fixtures.createReviewPermissionRequestStore } : {}),
    store: fixtures.beforeInvocationCommit || fixtures.onInvocationCommitted ? {
      ...store,
      commitFact: async (params) => {
        fixtures.beforeInvocationCommit?.(params);
        const row = await store.commitFact(params);
        fixtures.onInvocationCommitted?.(row);
        return row;
      },
    } : readRunControl ? {
      ...store,
      readControl: readRunControl,
      confirmReviewHolds: async request => ({
        ...await store.confirmReviewHolds(request),
        control: await readRunControl(),
      }),
    } : store,
    prepareStep: fixtures.prepareStep,
    executeStep: createWorkflowStepExecutorDispatcher({ session, detachedRun }),
    settleFinalActionReport: fixtures.settleFinalActionReport,
    settleStepResult: fixtures.settleStepResult ?? createWorkflowGoalCheckSettlement(async ({ originSessionId, batch }) => {
      expect(originSessionId).toBe('origin');
      await fixtures.beforeGoalCheckPublish?.(batch);
      const admitted = fixtures.goalCheckTrigger;
      const publication = admitted
        ? await readWorkflowGoalCheckBatchForTrigger(batch, admitted.firing, admitted.read)
        : batch;
      const saved = writeSessionGoalCheckAnswersV1(goalMetadata, publication, Date.now());
      if (!saved.ok) return 'changed';
      if (saved.metadata !== goalMetadata) {
        goalReceiptWrites += 1;
        goalMetadata = saved.metadata;
      }
      if (!saved.current) return 'changed';
      return readSessionWorkStatePrimaryGoalV1(saved.workState)?.status === 'complete' ? 'reached' : 'current';
    }, { readCurrent: params => store.readCurrent(params) }, readReviewRound),
    resolveWorkspace: createCoordinatorWorkspaceResolver({ store, projectWorkspace,
      originalCommittedRevision: fixtures.originalCommittedRevision, scm: {
      inspectLocation: async () => ({ inspection: { rootPath: workspace.checkoutRootPath } }),
      verifyRecordedWorkspace: async (descriptor, creationIntent) => verifyWorkflowWorkspaceCurrentness(descriptor, {
        creationIntent, pathIsDirectory: async () => true,
        inspectLocation: async () => ({ inspection: { rootPath: workspace.checkoutRootPath } }),
      }),
      ...fixtures.workspaceScm,
    } }),
    sessionContext: fixtures.sessionContext ?? {
      resolveSessionContext: async (recentTurns) => {
        const goal = readSessionWorkStateV1FromMetadata(goalMetadata)?.items.find(item => item.kind === 'goal');
        return {
          // As the Session context reader hands it over: a check never sees where a value comes from.
          goal: goal?.conditions ? { ...goal, conditions: goal.conditions.map(projectWorkflowGoalCriterionV1) } : goal,
          usage: { kind: 'unavailable' },
          turns: recentTurns > 0 && fixtures.recentSessionTurn
            ? [{ initiator: 'user', text: fixtures.recentSessionTurn }] : [],
          truncated: false,
        };
      },
      resolveSessionContextField: async (field) => {
        if (field === 'goal.currentRevision') {
          return readSessionWorkStateV1FromMetadata(goalMetadata)?.items.find(item => item.kind === 'goal')?.revision ?? null;
        }
        const value = field === 'usage.tokensUsed' ? fixtures.usage : fixtures.budget;
        if (value === undefined) throw new WorkflowInputResolutionError('missing_reference');
        return value;
      },
    }, action: { executor, buildContext: async params => context({ ...params, visibleTeamId }),
      observeApproval: fixtures.observeApproval,
      // The remote daemon boundary consumes the exact snapshot admitted by the real Run owner.
      observeWorkflow: async target => {
        const run = await runRetained(target.runId);
        const usageSummary = readRunUsage(target.runId);
        return { observation: 'terminal', matchedCondition: 'terminal', result: run.finalOutput,
          run: { ...runSummary(target.runId), state: run.state, ...(run.reason ? { errorCode: run.reason } : {}),
            ...(usageSummary ? { usageSummary } : {}) } };
      },
      observeRun: fixtures.observeNativeRun ?? (async (run) => nativeRuns.get(run.runId)?.intent === 'review'
        && (fixtures.reviewerProvisioningRefusal === 'retained'
          || (fixtures.reviewerProvisioningRefusal === 'first' && run.key === 'step-1-reviewer-1'))
        ? readActionCompletionRunObservationV1({ run: {
          status: 'failed', startedAtMs: 1, finishedAtMs: 2,
          error: { code: 'connected_service_run_materialization_blocked',
            ...(fixtures.reviewerProvisioningRefusal === 'first' ? { inputDispatch: 'not_attempted' as const } : {}) },
        } })
        : fixtures.reviewerFailureCode && nativeRuns.get(run.runId)?.intent === 'review'
        ? { kind: 'failed', code: fixtures.reviewerFailureCode }
        : { kind: 'completed', result: nativeRuns.get(run.runId)?.intent === 'plan' ? nativeRuns.get(run.runId)!.value : {}, commentIds: [...(fixtures.panelCommentIds ?? fixtures.comments?.().map((comment) => comment.id) ?? [])],
          reviewedFingerprint: 'panel-fingerprint', materialization: fixtures.reviewPartial
            ? { kind: 'partial', errorCode: 'review_materialization_partial' } : { kind: 'complete' },
          ...(fixtures.reviewerUsage ? { usage: fixtures.reviewerUsage } : {}) }),
    },
  });
  const runRetained = async (runId: string, controller = new AbortController()): Promise<WorkflowCoordinatorResult> => {
    const snapshot = openRetainedSnapshot(runId);
    activeRuns.set(runId, { runId, attempt: 1, controller });
    try {
      const visibleTeamId = readAdmittedWorkflowRunVisibleTeamIdV1('plain', snapshot, keyCensus(runId));
      const run = await coordinator(managedCreations.has(runId) ? snapshot.workspaceTarget.project : workspace, visibleTeamId)
        .run({ ...snapshot, runId, signal: controller.signal,
        ...(snapshot.origin?.kind === 'direct' && snapshot.origin.originSessionId
          ? { originSessionId: snapshot.origin.originSessionId } : {}) });
      terminalWorkflows.set(runId, run);
      return run;
    } catch (error) {
      // The Home fixture observes the lost executor while its committed invocation facts survive.
      if (error instanceof WorkflowRuntimeInterruption) terminalWorkflows.set(runId, { state: 'interrupted', reason: error.message });
      throw error;
    } finally {
      activeRuns.delete(runId);
    }
  };
  let goalInitialized = false;
  return { get store() { return store; }, get goalReceiptWrites() { return goalReceiptWrites; }, events, launches, notifications, goals, removedTriggers, scmRequests, reviewReads, commentReads, sessionTargets, sessionInputs, sentMessages, sentPermissions, aggregateReads, pendingVerification, reviewInventoryReads,
    nativeGoalCalls,
    reopenGoal: () => { goalRuntimeOpened = false; return goalControl('get'); },
    settleReviewAfterEnd: async (runId: string, result: WorkflowCoordinatorResult) => {
      const outcome = readWorkflowReviewEndOutcome(result.state);
      if (!outcome) throw new Error(`The Run has no Review end outcome: ${result.state}`);
      return settleWorkflowReviewRound({ runId, accepted: openRetainedSnapshot(runId), outcome,
        readInvocations: async () => store.list().filter(row => row.runId === runId),
        resolveReviewServices: async () => ({ records: reviewRecords }),
      });
    },
    readReviewMetadata: reviewRecords.readMetadata,
    readReviewTransportCounts: reviewRecords.readTransportCounts,
    readReview: (reviewId: string) => reviewRecords.read(reviewId),
    editReviewBody: reviewRecords.editBody,
    readRunUsage, runRetained, retainSnapshot, openRetainedSnapshot, executeHomeStorage, executeAction: executor.execute.bind(executor), readGoal: () => goalControl('get'),
    saveGoal: async (request: SessionGoalSetRequestV1) => {
      const result = await goalControl('set', request);
      if (SessionGoalGetResponseV1Schema.safeParse(result).data?.workState) goalInitialized = true;
      return result;
    },
    admitReview: (reviewInput: ReviewStartInput) => reviewRecords.start({ reviewId: 'review', title: 'Review',
      subjectKind: 'repository', sourceKind: 'workflow', reviewerIds: reviewReviewerIdsForStartV1(reviewInput), startedAt: 1 })
      .then(({ reviewRound }) => reviewRound),
    runAccepted: async (snapshot: Awaited<ReturnType<typeof accepted>>, origin = true, runId = 'builtin-run', signal?: AbortSignal) => {
      retainSnapshot(runId, snapshot);
      return coordinator().run({ ...openRetainedSnapshot(runId), runId, signal, ...(origin ? { originSessionId: 'origin' } : {}) });
    },
    run: async (definition: WorkflowDefinitionV1, evidence: Record<string, WorkflowJsonValue> = {}, origin = true, runId = 'builtin-run') => {
      store = createInMemoryWorkflowCoordinatorStore();
      if (fixtures.nativeGoal && !goalInitialized) {
        goalMetadata = mergeSessionWorkStateMetadataV1({ metadata: goalMetadata, nextOwned: {
          v: 1, backendId: fixtures.nativeGoal.kind, updatedAt: 1,
          items: [{ id: 'goal:native', kind: 'goal', origin: 'vendor', title: 'Finish the objective',
            status: 'active', updatedAt: 1, conditions: fixtures.goalConditions }],
        } });
        goalInitialized = true;
      }
      if (fixtures.happierGoal && !goalInitialized) {
        SessionGoalGetResponseV1Schema.parse(await goalControl('set', {
          objective: 'Finish the objective',
          ...(fixtures.goalConditions === undefined ? {} : { conditions: fixtures.goalConditions }),
        }));
        goalInitialized = true;
      }
      const keepGoing = resolveBuiltinWorkflowDefinitionV1('keep-going');
      const snapshot = await accepted(definition, evidence, origin, fixtures.discussionRead !== undefined, {
        ...(keepGoing && definition === keepGoing.definition ? {
          source: { kind: 'catalog', ref: 'builtin:keep-going', version: keepGoing.version },
        } : {}),
        contributedActions: fixtures.contributedActions,
        ...(definition === builtin('keep-going') ? {
          source: { kind: 'catalog' as const, ref: 'builtin:keep-going' as const, version: 1 },
          effects: { readOriginGoal: async (sessionId: string) => {
            if (sessionId !== 'origin') return null;
            const goal = readSessionWorkStateV1FromMetadata(goalMetadata)?.items.find(item => item.kind === 'goal');
            return goal?.revision ? { id: goal.id, revision: goal.revision, conditions: goal.conditions } : null;
          } },
        } : {}),
        ...(fixtures.reviewSessionAccess
          ? { admission: { kind: 'user' }, observeSessionAccess: () => fixtures.reviewSessionAccess!(++sessionAccessObservations) }
          : {}),
      });
      retainSnapshot(runId, snapshot);
      const outcome = await coordinator().run({ ...snapshot, runId, ...(origin ? { originSessionId: 'origin' } : {}) });
      if (outcome.state === 'failed') throw new Error(JSON.stringify({ outcome,
        failures: store.list().filter((row) => row.lifecycle === 'failed').map((row) => ({ blockId: row.blockId, reason: row.reason,
          ...(row.validationIssues ? { validationIssues: row.validationIssues } : {}) })), events }));
      return outcome;
    },
  };
}

type ReviewNativeRunOptions = NonNullable<Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2]>;

export async function withDeepSecSpawn(run: (fixture: Readonly<{
  accountId: string;
  directory: string;
  bin: string;
  native: Pick<ActionExecutorDeps, 'executionRunStart' | 'executionRunGet'>;
  assertSpawned: (count?: number) => Promise<void>;
  assertReadOnlyRefusal: (triggerAsk: boolean) => Promise<void>;
}>) => Promise<void>): Promise<void> {
  await withAdmittedSessionRun({ directOwner: true, machineRunOwner: true, machineId: defaultWorkspace.machineId,
    prepareAccountRoleOverrides: true, runtimePluginIds: [DEEPSEC_PLUGIN.manifest.id, otherAgentTarget.identity.pluginId, 'happier.scm.backend.git'],
    machineRunAgentIsolation: requester => ({
      requesterIdentity: { kind: 'isolated', requester, separationRequired: false },
      read: () => undefined,
    }),
    run: async fixture => {
      await runGit(fixture.directory, ['init']);
      await writeFile(join(fixture.directory, 'example.ts'), 'export const value = 1;\n');
      const marker = join(fixture.directory, 'deepsec-spawned');
      const bin = join(fixture.directory, 'fixture-bin');
      await writeExecutableShim({ dir: bin, fileName: 'deepsec',
        contents: `#!/bin/sh\nprintf '%s\\n' "$*" >> "${marker}"\nexit 0\n` });
      await writeExecutableShim({ dir: bin, fileName: 'claude',
        contents: '#!/bin/sh\nprintf "2.0.0"\nexit 0\n' });
      vi.stubEnv('PATH', [bin, process.env.PATH].join(delimiter));
      const bridge = fixture.bridge!;
      const native = createExecutionRunRpcActionDeps({ manager: bridge,
        context: { sessionId: null, cwd: fixture.directory, machineId: defaultWorkspace.machineId,
          serverId: 'home', serverUrl: fixture.serverHttpBaseUrl, runtimeAccountId: fixture.requesterWorkAttributionV1.accountId,
          readPromptCredentials: async () => fixture.credentials },
        isExecutionRunsEnabled: () => true,
        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
      });
      const startNative = vi.fn(native.executionRunStart);
      const assertSpawned = async (count = 1) => {
        expect(startNative).toHaveBeenCalledTimes(count);
        const attempt = startNative.mock.calls[count - 1];
        expect(attempt?.[2]?.actionCaller).toMatchObject({ kind: 'workflowRun', stepSavedByOwner: true,
          authenticatedStarterPolicySurface: 'ui' });
        const started = await startNative.mock.results[count - 1]?.value;
        expect(started).toMatchObject({ runId: expect.any(String) });
        const nativeId = started && 'runId' in started ? String(started.runId) : '';
        await bridge.waitForTerminal(nativeId);
        const state = bridge.get(nativeId);
        const commands = await readFile(marker, 'utf8').catch(() => '');
        expect(commands.split('\n').filter(command => command.startsWith('scan ')),
          JSON.stringify({ status: state?.status, error: state?.error, commands })).toHaveLength(count);
      };
      const assertReadOnlyRefusal = async (triggerAsk: boolean) => {
        expect(startNative).toHaveBeenCalledOnce();
        expect(startNative.mock.calls[0]?.[2]?.workflowTriggerAsk === true).toBe(triggerAsk);
        expect(startNative.mock.calls[0]?.[2]?.actionCaller).toMatchObject({ kind: 'workflowRun' });
        expect(startNative.mock.calls[0]?.[2]?.actionCaller).not.toHaveProperty('stepSavedByOwner');
        const started = await startNative.mock.results[0]?.value;
        const nativeId = started && 'runId' in started ? String(started.runId) : undefined;
        if (nativeId) await bridge.waitForTerminal(nativeId);
        expect(nativeId ? bridge.get(nativeId)?.error?.code : started && 'errorCode' in started ? started.errorCode : undefined,
          JSON.stringify({ started, caller: startNative.mock.calls[0]?.[2]?.actionCaller })).toBe('role_policy_unenforceable');
        expect(await readFile(marker, 'utf8').catch(() => '')).toBe('');
      };
      onTestFinished(() => { vi.unstubAllEnvs(); });
      await run({ accountId: fixture.requesterWorkAttributionV1.accountId, directory: fixture.directory, bin,
        native: { ...native, executionRunStart: startNative }, assertSpawned, assertReadOnlyRefusal });
    },
  });
}

export async function openNativeReviewTools(params: {
  context: NonNullable<ReviewNativeRunOptions['runtimeAccountContext']>;
  requester: AdmittedRequesterSessionBootstrap;
  installedExecutor: ReturnType<typeof createCliActionExecutorFromCredentials>;
  directory: string;
  runId: string;
  actorAccountId: string;
  installationId?: string;
  reviewVerification?: ReviewVerificationScopeV1;
  approvalProfileId?: string;
}) {
  const { context, requester, installedExecutor, directory, runId, reviewVerification, approvalProfileId } = params;
  const admission = context.machineAdmission;
  if (!admission) throw new Error('Requester admission is missing');
  const controller = new AbortController();
  const { signal } = controller;
  const isOccurrenceCurrent = () => !signal.aborted;
  const exec = createStablePluginExecService({ signal, isOccurrenceCurrent,
    agentIsolation: { requesterIdentity: { kind: 'isolated', separationRequired: false, accountAutomation: true, requester: requester.attribution },
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    async resolveExecutable() { throw new Error('The fixture has no native process'); },
    async resolvePath() { throw new Error('The fixture has no path lookup'); },
  });
  const placement = await admitAgentNativeMcpPlacementForHost(exec, signal);
  if (!placement) throw new Error('The native Run MCP placement is missing');
  const approvalContext: RpcActionExecutorContext = {
    ...context,
    machineAdmission: { ...admission, actorAccountId: params.actorAccountId, installationId: params.installationId ?? admission.installationId },
    requesterSessionBootstrap: requester, workspaceWrites: 'deny', reviewVerification, approvalProfileId,
  };
  const actions = createPluginInvocationActionsService({ seed: {
    ...createPluginActionCallerMaterializationFixture('acme.verifier'),
    plugin: { id: 'acme.verifier', version: '1.0.0' }, contribution: { id: 'verifier', qualifiedId: 'acme.verifier/agents/verifier' },
    occurrenceId: 'review-verifier', surface: 'agent', signal, isOccurrenceCurrent,
    processOwner: { kind: 'run', runId },
    approvalContext,
  }, actionExecutor: installedExecutor, async invokeContributedAction() { throw new Error('The verifier uses a built-in Action'); } });
  const mcp = await createNativeRunHappierMcpBridge({ services: { ...createUnavailablePluginServices(), actions, exec },
    signal, placement, directory, machineId: admission.machineId, runId,
    readPermission: () => ({ mode: 'read-only', witness: null, reviewVerification }),
  });
  onTestFinished(async () => { controller.abort(); await mcp.dispose(); });
  return (actionId: ActionId, input: unknown) => callSessionMcpTool({ source: 'happier', toolName: 'action_execute',
    args: { actionId, input }, sessionContext: mcp.readContext() });
}

export function taskResultActionDefinitions() {
  return [TRIAGE_RESOLVE_RESOURCE_ACTION_ID_V1, TRIAGE_READ_ENTRY_DETAIL_ACTION_ID_V1,
    GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1].map(id => {
    const manifest = id === GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1 ? GITHUB_MANIFEST : TRIAGE_MANIFEST;
    const parsedManifest = PluginManifestV2Schema.parse(manifest);
    const action = parsedManifest.contributes.actions.find(action => id === `${parsedManifest.id}/actions/${action.id}`);
    if (!action) throw new Error(`Missing Action: ${id}`);
    return projectDaemonContributedActionDefinition(parsedManifest, action);
  });
}

export const participants = ['one', 'two'].map(sessionId => ({ kind: 'session' as const, session: { serverId: 'home', sessionId } }));

export async function firingGoalFixture(beforeRemove?: () => Promise<void>) {
    const rows = new Map<string, AutomationDefinitionDetail>();
    const removals: string[] = [];
    const claims = new Map<string, { sessionId: string; triggerId: string; automationId: string }>();
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected persistence operation'); };
    const deps: WorkflowTriggerActionsDependencies = {
      newId: (kind) => kind === 'automation' ? 'firing-automation' : 'firing-trigger',
      resolveWorkflow: async () => ({ definition: builtin('keep-going') }),
      resolveSession: async () => ({ project: { machineId: workspace.machineId, directory: workspace.directory }, nativeGoalOwner: false }),
      resolveRunTrigger: async (runId) => claims.get(runId) ?? null,
      openContext: async (row) => row.executionRecipe?.v === 2 && row.executionRecipe.workflow.t === 'plain'
        ? row.executionRecipe.workflow.v : null,
      sealContext: async ({ templateVersion, context }) => AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
        v: 2, templateVersion, workflow: { t: 'plain', v: context }, triggerEvidence: null,
      }),
      openSessionLifecycleTrigger: async (row, item) => {
        const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, automationId: row.id, triggerId: item.id, triggerRevision: item.revision, triggerKind: item.kind },
          envelope: JSON.parse(item.triggerDefinitionEnvelope) });
        if (opened.kind !== 'available') throw new Error(opened.kind);
        return AutomationSessionLifecycleTriggerSchema.parse(opened.definition);
      },
      automations: {
        list: async () => ({ automations: [...rows.values()], nextCursor: null }),
        listDetails: async () => ({ automations: [...rows.values()], nextCursor: null }),
        get: async (id) => rows.get(id) ?? null,
        create: async (input) => {
          const row: AutomationDefinitionDetail = { id: input.automationId, name: input.name, description: null,
            enabled: input.enabled, targetType: null, existingSessionId: null, templateVersion: 1,
            lastRunAt: null, createdAt: 1, updatedAt: 1, workflowDefinitionId: input.workflowDefinitionId,
            scopeSessionId: input.scopeSessionId, executionRecipe: input.executionRecipe,
            assignments: [{ machineId: workspace.machineId, enabled: true, priority: 0, updatedAt: 1 }],
            triggers: input.triggers.map(({ triggerId, trigger }) => {
              const { enabled, ...definition } = trigger;
              const lifecycle = AutomationSessionLifecycleTriggerSchema.parse(definition);
              return AutomationTriggerDetailSchema.parse({ ...projectAutomationSessionLifecycleStructuralTrigger(lifecycle),
                enabled, id: triggerId, revision: 0, createdAt: 1, updatedAt: 1, remainingOccurrences: 1,
                status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: JSON.stringify(
                  sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding: { v: 1,
                    automationId: input.automationId, triggerId: AutomationTriggerIdSchema.parse(triggerId),
                    triggerRevision: 0, triggerKind: 'sessionLifecycle' }, definition: lifecycle })) });
            }),
          };
          rows.set(row.id, row); return row;
        },
        reconcile: async (id, input, _current, beforeWrite) => {
          await beforeWrite?.();
          await beforeRemove?.();
          const row = rows.get(id);
          if (!row) throw new Error('Missing Automation');
          removals.push(...input.removedTriggers.map((item) => item.triggerId));
          const next = { ...row, triggers: row.triggers.filter((trigger) =>
            !input.removedTriggers.some((item) => item.triggerId === trigger.id)) };
          rows.set(id, next); return next;
        },
        delete: unexpected,
      },
    };
    const triggers = createWorkflowTriggerActions(deps);
    const added = await triggers.sessionAdd({ sessionId: 'origin', target: { kind: 'workflow', ref: 'builtin:keep-going' },
      trigger: { kind: 'sessionLifecycle', enabled: true, subject: { kind: 'session', serverId: 'home', sessionId: 'origin' }, events: ['parentTurnCompleted'],
        policy: { kind: 'everyMatch' } } });
    if (!added.triggerId) throw new Error('Missing firing trigger');
    const firing = { sessionId: 'origin', triggerId: added.triggerId, automationId: added.set.automationId };
    claims.set('first-occurrence', firing);
    claims.set('coalesced-occurrence', firing);
    const definitions = createWorkflowDefinitionActions({ artifactStore: { list: async () => ({ items: [] }), read: async () => null,
      create: unexpected, update: unexpected, delete: unexpected }, encodeListCursor: (row) => row.artifactId,
      assertDefinitionWriteAllowed: async () => undefined });
    const workflowAction = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions, triggers,
      runs: { execute: unexpected } });
    return { rows, removals, firing, workflowAction, triggers };
  }

export function authoredEmptyReviewFixture() {
    const { inputs, defaults, blocks } = builtin('review-and-converge');
    const composition = blocks[0];
    const review = composition?.kind === 'if' ? composition.otherwise[0] : undefined;
    if (review?.kind !== 'action') throw new Error('Missing built-in Review action');
    const step = (id: string): WorkflowStep => ({
      kind: 'step', id, document: { text: id, references: [], attachments: [] },
      input: [], result: { kind: 'text' },
      execution: { conversation: { kind: 'origin_session' }, permissionMode: 'read-only' },
    });
    const h = harness({ emptyReviewComparison: true, session: () => 'done' });
    return { h, review, step, inputs, defaults,
      evidence: { reviewers: engineReviewers([engine]), then: 'fix' } };
  }

export const goalConditions = [
    { id: 'checkout-tests', name: 'Checkout tests', kind: 'qualitative', words: 'All checkout tests pass.', mustStay: false, proof: 'self' },
    { id: 'payments', name: 'Payments', kind: 'qualitative', words: 'Payments still work.', mustStay: true, proof: 'self' },
  ] satisfies NonNullable<SessionGoalSetRequestV1['conditions']>;

export function expectNativeGoalStanding(saved: SessionWorkStateV1 | null, checked: SessionWorkStateItemV1 | undefined) {
    const goal = saved?.items[0];
    if (!saved || !goal || !checked?.revision) throw new Error('Expected the saved Goal and its checked revision');
    const nativeGoal = { ...goal, origin: 'vendor' } as const;
    const completedAt = saved.updatedAt + 1;
    const metadata = mergeSessionWorkStateMetadataV1({
      metadata: { sessionWorkStateV1: { ...saved, items: [nativeGoal] } },
      nextOwned: { ...saved, updatedAt: completedAt,
        items: [{ ...nativeGoal, status: 'complete', completedAt, updatedAt: completedAt }],
      },
    });
    expect(metadata.sessionWorkStateV1.items[0]).toMatchObject({ status: 'active', providerStatus: 'complete' });
    const answers = checked.conditionAnswers?.filter(answer => 'invocation' in answer) ?? [];
    const reopened = writeSessionGoalCheckAnswersV1(metadata, { goalId: goal.id, revision: checked.revision, answers }, completedAt + 1);
    expect(reopened).toMatchObject({ ok: true, current: true, workState: { items: [{
      status: checked.status, providerStatus: 'complete', conditionAnswers: answers,
    }] } });
  }

export const latencyCondition = (id: string, command?: string) => ({
    id, name: id, kind: 'measure', measure: 'p95', subject: id, comparator: 'lt', target: '2', unit: 's',
    precision: 1, proof: 'self', mustStay: false,
    ...(command === undefined ? {} : { source: { kind: 'command', input: { command }, report: { kind: 'reading' } } }),
  } as const);

export const commandMeasurement = (subject: string, value: number) => ({
    exitCode: 0, stdout: '', stderr: '',
    report: { revision: 'checked-out-commit', environment: 'browser', runner: 'fixture-machine',
      reading: { kind: 'value', measure: 'p95', subject, unit: 's', period: { from: 0, to: 1 },
        value, coverage: 'complete' } },
  } as const);

export const orderCases = Array.from({ length: 34 }, (_, index) => `order-${index + 1}`);

export const orderSuite = { ...latencyCondition('checkout', 'check-orders'), caseIds: orderCases };

export const orderReading = (cases: readonly string[], includeLast = true) => {
    const command = commandMeasurement('checkout', 1.8);
    const stdout = JSON.stringify({ ...command.report.reading,
      caseValues: Object.fromEntries((includeLast ? cases : cases.slice(0, -1)).map(id => [id, 1.8])),
    });
    return { ...command, stdout, report: { ...command.report, reading: parseWorkflowReadingReportV1(stdout) } };
  };

export const reopenExperimentRows = {
  experimentReopenReplacement: [
    { target: 'replacement', intent: 'another_round' },
  ],
  experimentReopenReplacementRunAgain: [
    { target: 'replacement', intent: undefined },
  ],
  experimentReopenSameRun: [
    { target: 'same', intent: 'another_round' },
  ],
  experimentReopenSameRunAgain: [
    { target: 'same for a comparison with the same and changed command', intent: undefined },
  ],
  experimentReopenRetainedFiles: [
    { target: 'same with a returned file', intent: 'another_round', keepEarlier: false },
    { target: 'same with pictures', intent: 'another_round', keepEarlier: false },
    { target: 'same with picture files', intent: 'another_round', keepEarlier: false },
    { target: 'same with a confirmed predecessor', intent: 'another_round', keepEarlier: false },
  ],
  experimentReopenKeptChoice: [
    { target: 'same after explicitly keeping the earlier file', intent: 'another_round', keepEarlier: true },
  ],
  experimentReopenSameRunComparison: [
    { target: 'same', intent: undefined },
  ],
  experimentReopenAlreadyKept: [
    { target: 'already kept', intent: 'another_round' },
  ],
  experimentReopenNoKeptCommit: [
    { target: 'same without kept', intent: 'another_round' },
    { target: 'nothing kept', intent: 'another_round' },
  ],
  experimentReopenStopped: [
    { target: 'same after early end (Stop)', intent: 'another_round', early: 'cancelled' },
  ],
  experimentReopenSavedTodayFirstOrder: [
    { target: 'same after early end (saved Today-first order)', intent: 'another_round', early: 'cancelled' },
  ],
  experimentReopenInterrupted: [
    { target: 'same after early end (failure)', intent: 'another_round', early: 'failed' },
    { target: 'same after early end (interruption)', intent: 'another_round', early: 'interrupted' },
  ],
  experimentReopenFreshAfterEarlyEnd: [
    { target: 'same after early end (before any gain)', intent: 'another_round', early: 'empty' },
    { target: 'same after early end (fresh)', intent: undefined, early: 'cancelled' },
  ],
  experimentReopenMissingCommit: [
    { target: 'missing commit', intent: 'another_round' },
  ],
  experimentReopenThirdRound: [
    { target: 'same after a second round keeps nothing', intent: 'another_round',
      third: { stop: false, moved: false, fresh: false } },
  ],
  experimentReopenStoppedSecondRound: [
    { target: 'same after stopping the second round', intent: 'another_round',
      third: { stop: true, moved: false, fresh: false } },
    { target: 'a replacement after stopping the second round', intent: 'another_round',
      third: { stop: true, moved: true, fresh: false } },
  ],
  experimentReopenThirdRunAgain: [
    { target: 'same for Run again after a second round keeps nothing', intent: 'another_round',
      third: { stop: false, moved: false, fresh: true } },
  ],
} as const;

export const reopenExperimentCase: (scenario: typeof reopenExperimentRows[keyof typeof reopenExperimentRows][number]) => Promise<void> =
  async scenario => {
    const { target, intent } = scenario;
    const third = 'third' in scenario ? scenario.third : undefined;
    const early = 'early' in scenario ? scenario.early : undefined;
    const savedOrder = target === 'same after early end (saved Today-first order)';
    const today = 'a'.repeat(40);
    const kept = 'b'.repeat(40);
    const next = 'c'.repeat(40);
    const priorId = '00000000-0000-4000-8000-000000000ec0';
    const newId = '00000000-0000-4000-8000-000000000ec1';
    const moved = target === 'replacement' || target === 'missing commit' || target === 'nothing kept';
    const nothingKept = target === 'nothing kept' || target === 'same without kept';
    const usesRetained = moved || (intent === 'another_round' && !nothingKept);
    const cannotMeasureRetained = target === 'missing commit';
    const withReport = 'keepEarlier' in scenario;
    const keepEarlier = withReport && scenario.keepEarlier;
    const withPictureFiles = target === 'same with picture files';
    const withPictures = withPictureFiles || target === 'same with pictures';
    const pixels = [
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQazwCAAI8AWyGmJYeAAAAAElFTkSuQmCC',
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQkZkGAAEmAM+LNmlQAAAAAElFTkSuQmCC',
    ].map(pixel => Uint8Array.from(Buffer.from(pixel, 'base64')));
    let firstPictureBuild = true;
    const later = 'd'.repeat(40);
    const retainedRevision = nothingKept ? today : kept;
    const newMachine = moved ? 'other-machine' : workspace.machineId;
    const observed: Array<{ machineId: string; revision: string; value: number }> = [];
    const fallsBack = target === 'same with a confirmed predecessor';
    const comparesCommands = target === 'same for a comparison with the same and changed command';
    const priorSamples = [{ revision: today, value: 9 }, { revision: kept, value: fallsBack ? 2 : 3 },
      ...(withReport ? [{ revision: later, value: fallsBack ? 1.8 : keepEarlier ? 2 : 5 }] : []),
      fallsBack ? { revision: later, value: 2.4 }
        : keepEarlier ? { revision: later, value: 2 } : { revision: kept, value: nothingKept ? 18 : comparesCommands ? 4 : 3 }];
    const gains = [
      { revision: 'e'.repeat(40), value: 7 }, { revision: 'f'.repeat(40), value: 5 }, { revision: kept, value: 3 },
    ];
    const blockedSample = { revision: next, value: 2 };
    const sampleQueue = early ? [priorSamples[0]!, ...(early === 'empty' ? [] : [...gains, blockedSample])] : [...priorSamples];
    const realized: string[] = [];
    let projectHead = today;
    const reports: Array<{ summary: string; deliverables: [{ kind: 'artifact'; artifactId: string; bodyVersion: number }] }> = [];
    const reportHomeUrl = 'https://experiment-returns.test';
    const reportHomeId = 'srv_experiment_returns';
    const priorLesson = 'The cache key must include the currency.';
    const secondLesson = 'Batching prices makes cold reads slower.';
    const rejectedConfirmation = { revision: kept, value: 20 };
    const confirming = Promise.withResolvers<void>();
    const confirmReleased = Promise.withResolvers<void>();
    let round = 1;
    const accountId = 'experiment-starter';
    const withSettings = target === 'same';
    const settings = { coordinationHelperQuietReport: { afterMinutes: 2 } };
    let teamQuietMinutes: number | undefined;
    const builderQuiet: unknown[] = [];
    const reportHome = withReport ? createKeepingArtifactHome(accountId, {}) : undefined;
    const people = createRequesterHopFixture({ installed: { accountId: 'installed' }, requester: { accountId },
      foreign: { accountId: 'unrelated' }, sessionId: 'not-the-run-session' });
    const credentials = people.requester.credentials;
    const encryptedCredentials = { ...credentials, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(41) } };
    const pictureSessionId = 'c0d0e0f0-0000-4000-8000-000000000001';
    const reportCredentials = withPictureFiles ? credentials : encryptedCredentials;
    const mode = withPictureFiles ? 'plain' : 'e2ee';
    const artifactStore = reportHome && createAccountArtifactStore({ credentials: reportCredentials, serverIdentityId: reportHomeId,
      getAccountEncryptionMode: async () => mode });
    if (reportHome) {
      if (withPictureFiles) await updateMachineRegistration(() => ({ machineId: workspace.machineId, accountId }));
      const currentness = await createAccountSealCurrentnessFixture(encryptedCredentials, reportHomeId);
      const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const { origin, pathname } = new URL(url);
        expect(origin).toBe(reportHomeUrl);
        if (pathname === '/v1/features' && withPictureFiles) return { status: 200, data: { features: {}, capabilities: {} } };
        if (pathname.startsWith('/v2/sessions/') && withPictureFiles) {
          expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
          const id = pathname.split('/').at(-1)!;
          const session = createSessionRecordFixture({ id, encryptionMode: 'plain',
            metadata: JSON.stringify({ machineId: workspace.machineId, path: workspace.directory }) });
          return { status: 200, data: { session } };
        }
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
        if (pathname === '/v1/account/encryption/currentness') return withPictureFiles
          ? createAccountEncryptionCurrentnessRequestFixture(credentials)() : { status: 200, data: currentness };
        if (pathname.startsWith('/v1/artifacts/') && config?.headers?.Authorization === `Bearer ${people.foreign.credentials.token}`) {
          return { status: 404, data: { error: 'artifact_not_found' } };
        }
        if (pathname.includes('/blobs/')) return { status: 200, data: reportHome.rows.get(pathname.split('/')[3]!)?.blob };
        return reportHome.handle('GET', pathname, undefined, config);
      });
      const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        const { origin, pathname } = new URL(url);
        expect(origin).toBe(reportHomeUrl);
        expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
        const createsArtifact = pathname === ARTIFACT_UPLOAD_PATH_V1 || pathname === '/v1/artifacts';
        const response = reportHome.handle('POST', createsArtifact ? '/v1/artifacts' : pathname, body, config);
        if (withPictureFiles && createsArtifact) {
          const row = reportHome.rows.get(String(readCarrierMutation(body).id))!;
          row.encryptionMode = 'plain';
        }
        return response;
      });
      onTestFinished(() => { get.mockRestore(); post.mockRestore(); });
    }
    const reportSettlement = withReport ? createWorkflowFinalActionReportSettlement({ accountId,
      credentials: encryptedCredentials, serverId: reportHomeId, serverIdentityId: reportHomeId, serverHttpBaseUrl: reportHomeUrl,
      origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'experiment-request', requester: { accountId, serverId: reportHomeId } } },
      buildContext: () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveProjectKey: async () => 'pricing-project',
    }) : undefined;
    const inReportHome = <T>(fn: () => T) => runWithServerHttpBaseUrl({ serverId: reportHomeId, serverApiUrl: reportHomeUrl }, fn);
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      [ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] },
    } });
    const approvalsCreate = vi.fn<NonNullable<ActionExecutorDeps['approvalsCreate']>>()
      .mockRejectedValue(new Error('Keeping the experiment pictures must not create an approval request'));
    const stepReportSettlement = createWorkflowStepReportSettlement(createWorkflowStepReportPublication({
      machineId: workspace.machineId, accountId, credentials: reportCredentials,
      serverId: reportHomeId, serverIdentityId: reportHomeId, serverHttpBaseUrl: reportHomeUrl,
    }));
    if (withPictureFiles) {
      expect(resolveActionApprovalRouting({
        actionId: ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, spec: getActionSpec(ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1),
        input: { sessionId: pictureSessionId, path: 'before.png' }, settings: actionsSettings,
        context: { surface: 'agent', authority: 'account_automation', defaultSessionId: pictureSessionId, callerPermissionMode: 'default' },
      }).required).toBe(true);
    }
    const h = harness({
      accountId, noDefaultAgent: true, originalCommittedRevision: today, bypassCommandApprovals: true,
      ...(withPictureFiles ? { actionsSettings, approvalsCreate, workSessionId: pictureSessionId,
        settleStepResult: input => inReportHome(() => stepReportSettlement({
          step: input.step, result: input.result, runId: input.invocation.runId, recordId: input.invocation.recordId,
          sessionId: input.sessionId, directory: input.execution.workspace.directory, origin: input.execution.origin,
          signal: input.execution.signal,
        })),
      } : {}),
      ...(withSettings ? {
        readWorkflowManagedDefaults: async () => ({
          memberDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 9 } } },
          projectDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } },
          ...(teamQuietMinutes === undefined ? {} : { teamName: 'Engineering', teamDefaults: {
            team: { fixedSettings: { coordinationHelperQuietReport: { afterMinutes: teamQuietMinutes } } }, groups: {},
          } }),
        }),
        observeSessionStart: ({ step, execution }) => {
          if (step.id === 'build') builderQuiet.push(execution.helperQuietReport);
        },
        agentResult: { answers: [
          { conditionId: 'page-still-works', status: 'met', reason: 'Opened the pricing page.' },
          { conditionId: 'measurement-basis', status: 'met', reason: 'Same workload' },
        ] },
      } : {}),
      ...(early === 'interrupted' ? { beforeInvocationCommit: fact => {
        if (round === 1 && observed.length === 5 && fact.lifecycle === 'completed') throw new WorkflowRuntimeInterruption();
      } } : {}),
      ...(early === 'failed' ? { scmComparison: async ({ source }) => {
        if (round === 1 && source?.kind === 'revisionRange' && source.headOid === next) {
          return { success: false, error: 'Cannot read the fourth revision', errorCode: 'DIFF_UNAVAILABLE' };
        }
        // The workflow compares only the explicitly protected measuring files.
        return { success: true, changedPaths: [] };
      } } : {}),
      settleFinalActionReport: reportSettlement && (input => inReportHome(() => reportSettlement(input))),
      session: async (stepId, _input, step) => {
        const answer = { idea: 'Candidate', change: 'Changed the page',
          lesson: round === 1 ? priorLesson : round === 2 ? secondLesson : 'Next lesson' };
        if (!artifactStore || stepId !== 'build' || (round !== 1 && !withPictures)) return answer;
        if (withPictures) {
          const missingAfter = round === 1 && !firstPictureBuild;
          firstPictureBuild = false;
          if (withPictureFiles) {
            const directory = step.workspace.directory;
            if (!directory) throw new Error('The builder needs its trial workspace');
            await writeFile(join(directory, 'before.png'), pixels[round - 1]!);
            if (!missingAfter) await writeFile(join(directory, 'after.png'), pixels[2 - round]!);
            return { ...answer, report: { summary: 'Pricing page pictures', deliverables: ['before.png', 'after.png'].map(path => ({
              kind: 'workspace_file', sessionId: pictureSessionId, path,
            })) }, pictures: { before: { path: 'before.png', width: 1, height: 1 }, after: { path: 'after.png', width: 1, height: 1 } } };
          }
          return inReportHome(async () => {
            const deliverables: Array<{ kind: 'artifact'; artifactId: string; bodyVersion: number; mime: string }> = [];
            const pictures: Record<string, { address: { artifactId: string; bodyVersion: number }; width: number; height: number }> = {};
            for (const [label, bytes] of [
              ['before', pixels[round - 1]!], ...(missingAfter ? [] : [['after', pixels[2 - round]!] as const]),
            ] as const) {
              const mime = 'image/png';
              const { artifactId, revision: { bodyVersion } } = await artifactStore.create({
                header: { title: label, mime }, binary: { bytes, mime }, savedBy: { kind: 'person', accountId },
              });
              deliverables.push({ kind: 'artifact', artifactId, bodyVersion, mime });
              pictures[label] = { address: { artifactId, bodyVersion }, width: 1, height: 1 };
            }
            return { ...answer, report: { summary: 'Pricing page pictures', deliverables }, pictures };
          });
        }
        const summary = `Finished pricing page ${reports.length + 1}`;
        const report = await inReportHome(async () => {
          const header = { title: summary };
          const { artifactId, revision } = await artifactStore.create({ header, body: 'Draft', savedBy: { kind: 'person', accountId } });
          const saved = await artifactStore.update({ artifactId, expectedRevision: revision, header, body: summary,
            savedBy: { kind: 'person', accountId } });
          if (!saved.ok) throw new Error(JSON.stringify(saved));
          return { summary, deliverables: [{ kind: 'artifact', artifactId, bodyVersion: saved.revision.bodyVersion }] } satisfies (typeof reports)[number];
        });
        reports.push(report);
        return { ...answer, report };
      },
      prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
        pathIsDirectory: async () => true,
        inspectLocation: async () => ({ inspection: { rootPath: workspace.directory, committedRevision: projectHead } }),
      }),
      workspaceScm: {
        verifyRecordedWorkspace: async () => 'available',
        realizeWorktree: async ({ baseRef, displayName }) => {
          realized.push(baseRef);
          if ((cannotMeasureRetained || (moved && nothingKept)) && round > 1 && baseRef === kept) {
            throw Object.assign(new Error('missing fixture commit'), { code: 'ref_unavailable' });
          }
          const directory = withPictureFiles ? await mkdtemp(join(tmpdir(), 'experiment-pictures-')) : '/repo/worktrees/' + displayName;
          if (withPictureFiles) onTestFinished(() => rm(directory, { recursive: true, force: true }));
          return { directory, checkoutRootPath: directory, branchName: displayName };
        },
      },
      machineCommandRun: async (_command, context) => {
        const sample = sampleQueue.shift();
        const machine = context.externalActionTarget;
        if (!sample || machine?.kind !== 'machine') throw new Error('Unexpected measurement');
        observed.push({ machineId: machine.machineId, ...sample });
        if (third?.stop && sample === rejectedConfirmation
          || round === 1 && (early === 'empty' && sample === priorSamples[0] || early === 'cancelled' && sample === blockedSample)) {
          confirming.resolve();
          await confirmReleased.promise;
        }
        return { exitCode: 0, stdout: '', stderr: '', report: { revision: sample.revision, environment: 'browser', runner: machine.machineId,
          reading: { kind: 'value', measure: 'p95', subject: 'price', unit: 's', period: { from: 0, to: 1 },
            value: sample.value, coverage: 'complete' } } };
      },
    });
    const birth = (machineId: string, managedId: string) => ({ homeId: 'home', machineId, managedId });
    const firstBirth = birth(workspace.machineId, 'initial-computer');
    const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default' } as const;
    const projectAccountRowCipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null,
      randomBytes: () => { throw new Error('Plain Account needs no keys'); } });
    const start = async (input: unknown, computer: ReturnType<typeof birth>) => {
      const bound = bindManagedRunStartV1({ ownComputer: true, directory: '/repo',
        workflowRun: WorkflowRunStartRequestV1Schema.parse(input),
      }, computer);
      const target = { kind: 'machine', machineId: bound.project.machineId, project: bound.project } as const;
      const requestId = bound.input.runId;
      if (!requestId) throw new Error('Missing fixture Run ID');
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
        binding: { serverIdentityId: 'home', accountId, custodianAccountId: accountId,
          authentication: { kind: 'account', tokenEpoch: 0 }, machineId: target.machineId, installationId: 'installation',
          requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
          target, admittedMachineRole: 'manage', actionId: WORKFLOW_RUN_START_ACTION_ID_V1 } });
      const response = await h.executeAction(WORKFLOW_RUN_START_ACTION_ID_V1, bound.input, {
        ...ui, actionCaller: { kind: 'host' }, runtimeAccountId: accountId, serverIdentityId: 'home',
        actionRequestId: requestId, externalActionTarget: target, externalActionContinuation: true,
        externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
          accountId, serverId: 'home', accountEncryptionMode: 'plain', projectAccountRowCipher,
          isCurrent: async () => true, readArtifact: async () => null,
        } },
      });
      expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { admission: 'created' } });
    };
    const open = async (runId: string) => {
      const response = await h.executeAction(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false }, ui);
      if (!response.ok) throw new Error(JSON.stringify(response));
      return WorkflowRunGetResultV1Schema.parse(response.result);
    };
    const project = async (run: ReturnType<typeof WorkflowRunGetResultV1Schema.parse>['run']) => {
      const current = await Promise.all(h.store.list().filter(row => row.runId === run.id)
        .map(row => h.store.readInvocationBindingRow(row.recordId)));
      return projectExperimentRun(run, current.flatMap(row => row ? [row] : []));
    };
    const definition = savedOrder ? builtin('improve-through-experiments') : undefined;
    const todayFirst = definition?.blocks.find(block => block.id === 'baseline-repeats');
    const retainedSecond = definition?.blocks.find(block => block.id === 'retained-repeats');
    const opening = definition?.blocks.filter(block => block === todayFirst || block === retainedSecond) ?? [];
    const source = definition && todayFirst && retainedSecond
      ? { kind: 'inline', definition: { ...definition, blocks: definition.blocks.map(block =>
        block === opening[0] ? todayFirst : block === opening[1] ? retainedSecond : block) } } as const
      : { kind: 'catalog', workflow: 'builtin:improve-through-experiments' } as const;
    const inputs = { objective: 'Reduce price page latency', conditions: [{ kind: 'measure', id: 'speed', name: 'Price page latency',
      measure: 'p95', unit: 's', subject: 'price', comparator: 'lt', target: '12', precision: 2,
      mustStay: false, proof: 'self' }, ...(withSettings ? [{ kind: 'qualitative', id: 'page-still-works',
        name: 'Page still works', words: 'The pricing page opens.', mustStay: true, proof: 'independent' }] : [])], measurement: './latency-suite',
    mode: withReport || early ? 'keep_trying' : 'try_one_change', boldness: 'careful',
    maxTries: early ? 4 : withReport ? 2 : 1, maxElapsedMs: 3_600_000,
    ...(early === 'failed' ? { measurementFiles: ['latency-suite'] } : {}) };
    const roleOverrides = [
      { roleId: 'builder', engine: { agentTargetKey: otherEngine } },
      { roleId: 'second_opinion', engine: { agentTargetKey: engine } },
    ];
    await start({ runId: priorId, source, inputs, roleOverrides, ...(withSettings ? { settings } : {}) }, firstBirth);
    const assertQuietSettings = (runId: string) => {
      const expected = { source: 'request', value: { afterMinutes: 2 } };
      expect(builderQuiet.splice(0)).toEqual([expect.objectContaining(expected)]);
      const launches = h.launches.filter(({ request }) => request.intent === 'agent');
      expect(launches.length).toBeGreaterThan(0);
      expect(launches.map(({ request }) => request.tellLeadWhenQuietAfterMs))
        .toEqual(launches.map(() => 120_000));
      h.launches.length = 0;
      const snapshot = h.openRetainedSnapshot(runId);
      for (const id of ['build', ...Object.values(workflowExperimentCheckBlocks)]) {
        expect(snapshot.materializedLeaves.find(leaf => leaf.blockId === id)?.selection.helperQuietReport).toMatchObject(expected);
      }
    };
    const firstRun = h.runRetained(priorId);
    if (early === 'empty' || early === 'cancelled') {
      try {
        await Promise.race([
          confirming.promise,
          firstRun.then((result: unknown) => { throw new Error(`The experiment ended before Stop: ${JSON.stringify(result)}`); }),
        ]);
        const { run } = await open(priorId);
        await expect(h.executeAction(WORKFLOW_RUN_CANCEL_ACTION_ID_V1, { runId: priorId, expectedRevision: run.revision }, ui))
          .resolves.toMatchObject({ ok: true, result: { intent: 'cancel_requested' } });
      } finally {
        confirmReleased.resolve();
      }
    }
    const first = early === 'interrupted' ? undefined : await firstRun;
    if (early === 'interrupted') await expect(firstRun).rejects.toThrow('runtime_interrupted');
    if (early) {
      const opened = await open(priorId);
      expect(observed[0]?.revision).toBe(today);
      expect(opened.run.state).toBe(early === 'empty' ? 'cancelled' : early);
      if (first) expect(first.state).toBe(opened.run.state);
      expect(opened.result).toBeUndefined();
      const evaluated = h.store.list().filter(row => row.runId === priorId && row.blockId === 'evaluate' && row.lifecycle === 'completed');
      expect(evaluated, JSON.stringify(h.store.list().filter(row => row.lifecycle === 'failed').map(row => [row.blockId, row.reason]))).toHaveLength(early === 'empty' ? 0 : 3);
      const continuing = intent === 'another_round' && early !== 'empty';
      const snapshot = h.openRetainedSnapshot(priorId);
      const replay = prepareWorkflowRunStartV1({ definition: snapshot.authoredDefinition, acceptedContext: snapshot,
        replay: { runId: priorId, ...(intent === undefined ? {} : { intent }) } });
      await start({ runId: newId, source: replay.source, inputs: replay.inputs }, firstBirth);
      const context = h.openRetainedSnapshot(newId).inputs[WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1];
      if (intent === 'another_round') {
        const { outcomes } = z.object({ outcomes: z.array(z.object({ invocationRecordId: z.string(), result: z.unknown().optional() })) }).parse(context);
        const carried = new Map(outcomes.map(row => [row.invocationRecordId, row.result]));
        for (const row of evaluated) expect(carried.get(row.recordId)).toEqual(row.result);
      } else {
        expect(context).toBeNull();
      }
      round = 2;
      realized.length = 0;
      const before = observed.length;
      const nextRevision = '1'.repeat(40);
      const todayReading = { revision: today, value: 9 };
      const retainedReading = { revision: kept, value: 3 };
      const starting = !continuing ? [todayReading] : savedOrder ? [todayReading, retainedReading] : [retainedReading, todayReading];
      sampleQueue.push(...starting, ...Array.from({ length: 5 }, () => ({ revision: nextRevision, value: 1 })));
      await h.store.commitFrontier({ nextBlockOrdinal: 0 });
      await expect(h.runRetained(newId)).resolves.toMatchObject({ state: 'succeeded' });
      const startingRevisions = starting.map(sample => sample.revision);
      expect(realized.slice(0, starting.length)).toEqual(startingRevisions);
      expect(observed.slice(before, before + starting.length).map(sample => sample.revision)).toEqual(startingRevisions);
      const view = await project(opened.run);
      if (early !== 'empty') {
        expect(view.keptVersion).toMatchObject({ status: 'kept', revision: kept });
        expect(view.best).toBeDefined();
      }
      if (continuing) expect(realized[2]).toBe(kept);
      return;
    }
    expect(first, JSON.stringify(h.store.list().filter(row => row.lifecycle !== 'completed')
      .map(row => ({ blockId: row.blockId, reason: row.reason, issues: row.validationIssues }))))
      .toMatchObject({ state: 'succeeded' });
    if (withSettings) {
      assertQuietSettings(priorId);
      teamQuietMinutes = 15;
    }
    const original = await open(priorId);
    expect(original.run.machineId).toBe(workspace.machineId);
    expect(original.result).toMatchObject({ keptVersion: nothingKept ? { status: 'none' } : { status: 'kept', revision: keepEarlier ? later : kept } });
    if (nothingKept) expect(original.result).not.toHaveProperty(WORKFLOW_CONTINUATION_REVISION_RESULT_V1);
    const oldView = await project(original.run);
    expect(oldView).toMatchObject({
      baselineReadings: [{ reading: { value: 9 }, source: { invocation: { runId: priorId } } }],
    });
    if (fallsBack) {
      expect(oldView.confirmation).toMatchObject({ status: 'did_not_hold', chosen: { source: { revision: later } } });
    }
    if (comparesCommands) {
      expect(oldView.confirmation).toMatchObject({ status: 'held', readings: [{ reading: { value: 4 } }] });
      const versions = [{ revision: next }, { revision: kept,
        invocations: oldView.confirmation!.readings.map(({ source }) => source.invocation) }];
      projectHead = next;
      for (const [runId, measurement, fresh] of [
        [newId, inputs.measurement, false],
        ['00000000-0000-4000-8000-000000000ec2', './other-latency-suite', true],
      ] as const) {
        const before = observed.length;
        sampleQueue.push({ revision: next, value: 2 }, ...(fresh ? [{ revision: kept, value: 7 }] : []));
        await start({ runId, source, inputs: { ...inputs, measurement, mode: 'compare', versions }, roleOverrides }, firstBirth);
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        const result = await h.runRetained(runId);
        expect(result, JSON.stringify(h.store.list().filter(row => row.runId === runId && row.lifecycle !== 'completed')
          .map(row => ({ blockId: row.blockId, reason: row.reason, issues: row.validationIssues }))))
          .toMatchObject({ state: 'succeeded' });
        const compared = await project((await open(runId)).run);
        expect(compared.attempts.find(attempt => attempt.revision === kept)?.readings).toMatchObject([
          { reading: { value: fresh ? 7 : 4 }, source: { invocation: { runId: fresh ? runId : priorId } } },
        ]);
        expect(observed.slice(before).map(({ revision, value }) => ({ revision, value })))
          .toEqual(fresh ? [{ revision: next, value: 2 }, { revision: kept, value: 7 }] : [{ revision: next, value: 2 }]);
      }
      return;
    }
    if (withPictures) {
      expect(oldView.attempts.find(attempt => attempt.revision === kept)?.pictures).toBeDefined();
      const incomplete = oldView.attempts.find(attempt => attempt.revision === later);
      expect(incomplete).toBeDefined();
      expect(incomplete?.pictures).toBeUndefined();
      expect(oldView.keptVersion).toMatchObject({ status: 'kept', revision: kept });
    } else if (artifactStore) {
      const expectReturned = async (choice: number, runId: string, revision: string) => {
        const { summary, deliverables: [{ artifactId, bodyVersion }] } = reports[choice]!;
        const opened = await open(runId);
        expect(opened.result).toMatchObject({
          [WORKFLOW_FINAL_REPORT_RESULT_V1]: `${summary}\nArtifact, version ${bodyVersion} (Artifact ${artifactId})`,
          [WORKFLOW_CONTINUATION_REVISION_RESULT_V1]: revision,
        });
        // A reader finds the kept version by its measurement, also when a file came back with it.
        const view = await project(opened.run);
        expect(view.attempts.filter(({ readings }) => readings.some(({ source: { invocation } }) =>
          isDeepStrictEqual(invocation, view.best))).map(attempt => attempt.revision)).toEqual([revision]);
        const artifact = await inReportHome(() => artifactStore.read(artifactId));
        expect(readArtifactReturnedV1(artifact?.provenance)).toMatchObject({ bodyVersion, by: { kind: 'workflow_run', id: runId } });
      };
      expect(reports).toHaveLength(2);
      const automatic = keepEarlier ? 1 : 0;
      await expectReturned(automatic, priorId, keepEarlier ? later : kept);
      const unchosen = reports[1 - automatic]!.deliverables[0].artifactId;
      expect(readArtifactReturnedV1((await inReportHome(() => artifactStore.read(unchosen)))?.provenance)).toBeNull();
      if (keepEarlier) {
        const keepId = '00000000-0000-4000-8000-000000000ec7';
        const chosen = oldView.attempts[0]!;
        const versions = [
          { revision: today, invocations: oldView.baselineReadings.map(({ source }) => source.invocation) },
          { revision: kept, invocations: [...chosen.readings.map(({ source }) => source.invocation), chosen.build!.address] },
        ];
        await start({ runId: keepId, source, inputs: { ...inputs, mode: 'compare', keepVersion: kept, versions }, roleOverrides }, firstBirth);
        sampleQueue.push({ revision: kept, value: 3 });
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        const keptEarlier = await h.runRetained(keepId);
        expect(keptEarlier).toMatchObject({ state: 'succeeded' });
        await expectReturned(0, keepId, kept);
        const reopened = await open(keepId);
        expect(reopened.result).toMatchObject({ keptVersion: { status: 'kept', revision: kept },
          confirmationStatus: 'held' });
        expect((await project(reopened.run)).keptVersion).toMatchObject({ confirmationStatus: 'held' });

        const snapshot = h.openRetainedSnapshot(keepId);
        const replay = prepareWorkflowRunStartV1({ definition: snapshot.authoredDefinition, acceptedContext: snapshot,
          replay: { runId: keepId, intent: 'another_round' } });
        await start({ runId: newId, source: replay.source, inputs: replay.inputs }, firstBirth);
        sampleQueue.push({ revision: kept, value: 8 }, { revision: today, value: 14 }, { revision: kept, value: 8 });
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        const continued = await h.runRetained(newId);
        expect(continued).toMatchObject({ state: 'succeeded' });
        const continuedRun = (await open(newId)).run;
        expect((await project(continuedRun)).retainedBaseline).toMatchObject({
          confirmationStatus: 'held', readings: [{ reading: { value: 8 }, source: { revision: kept } }],
        });
        expect(await open(priorId)).toEqual(original);
        return;
      }
    } else {
      expect(original.result).not.toHaveProperty(WORKFLOW_FINAL_REPORT_RESULT_V1);
    }
    const opened = original;
    const snapshot = h.openRetainedSnapshot(priorId);
    const replay = prepareWorkflowRunStartV1({ definition: snapshot.authoredDefinition, acceptedContext: snapshot,
      replay: { runId: priorId, ...(intent === undefined ? {} : { intent }) } });
    if (target === 'already kept') projectHead = kept;
    await start({ runId: newId, source: replay.source, inputs: replay.inputs },
      moved ? birth(newMachine, 'replacement-computer') : firstBirth);
    const admitted = h.openRetainedSnapshot(newId).inputs[WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1];
    expect((admitted as { continuation?: unknown } | null)?.continuation)
      .toEqual(usesRetained ? { revision: retainedRevision, replacementComputer: moved } : undefined);

    const todayOnTarget = { revision: today, value: 14 };
    const retainedOnTarget = { revision: retainedRevision, value: 8 };
    // Between the Project start and the kept reading: replay must reject this apparent gain.
    const nextOnTarget = { revision: next, value: usesRetained && !moved ? 10 : 5 };
    const startingSamples = [retainedOnTarget, todayOnTarget];
    const expected = cannotMeasureRetained ? []
      : usesRetained ? [...startingSamples, nextOnTarget, ...(withReport ? [nextOnTarget] : []), third ? rejectedConfirmation : !moved ? retainedOnTarget : nextOnTarget]
        : [todayOnTarget, nextOnTarget, nextOnTarget];
    sampleQueue.push(...expected);
    realized.length = 0;
    round = 2;
    await h.store.commitFrontier({ nextBlockOrdinal: 0 });
    const second = h.runRetained(newId);
    if (third?.stop) {
      try {
        await Promise.race([
          confirming.promise,
          second.then(result => { throw new Error(`Round two ended before confirmation: ${JSON.stringify(result)}`); }),
        ]);
        const { run } = await open(newId);
        await expect(h.executeAction(WORKFLOW_RUN_CANCEL_ACTION_ID_V1, { runId: newId, expectedRevision: run.revision }, ui))
          .resolves.toMatchObject({ ok: true, result: { intent: 'cancel_requested' } });
      } finally {
        confirmReleased.resolve();
      }
      await expect(second).resolves.toMatchObject({ state: 'cancelled' });
    } else {
      await second;
    }
    if (withSettings) assertQuietSettings(newId);
    expect(observed).toEqual([
      ...priorSamples.map(row => ({ machineId: workspace.machineId, ...row })),
      ...expected.map(row => ({ machineId: newMachine, ...row })),
    ]);
    expect(await open(priorId)).toEqual(opened);
    const reopened = await open(newId);
    if (artifactStore && !withPictures) {
      expect(reopened.result).not.toHaveProperty(WORKFLOW_FINAL_REPORT_RESULT_V1);
      const { artifactId, bodyVersion } = reports[0]!.deliverables[0];
      const artifact = await inReportHome(() => artifactStore.read(artifactId));
      expect(readArtifactReturnedV1(artifact?.provenance)).toMatchObject({ bodyVersion, by: { kind: 'workflow_run', id: priorId } });
    }
    expect(await project(opened.run)).toEqual(oldView);
    const newView = await project(reopened.run);
    if (withPictures && artifactStore) {
      const oldPair = (await project((await open(priorId)).run)).attempts.find(attempt => attempt.revision === kept)?.pictures;
      const newPair = newView.attempts.find(attempt => attempt.revision === next)?.pictures;
      expect(oldPair).toBeDefined();
      expect(newPair).toBeDefined();
      expect(newPair).not.toEqual(oldPair);
      for (const [pair, [before, after]] of [[oldPair!, pixels], [newPair!, [...pixels].reverse()]] as const) {
        for (const [{ address: { artifactId, bodyVersion }, width, height }, bytes] of [[pair.before, before], [pair.after, after]] as const) {
          expect({ width, height }).toEqual({ width: 1, height: 1 });
          if (withPictureFiles) expect(bodyVersion).toBe(reportHome?.rows.get(artifactId)?.bodyVersion);
          const reopened = await inReportHome(() => artifactStore.readRevisionContent(artifactId, { bodyVersion }));
          expect(reopened?.bytes).toEqual(bytes);
        }
      }
      if (withPictureFiles) expect(approvalsCreate).not.toHaveBeenCalled();
      const refused = createAccountArtifactStore({ credentials: { ...reportCredentials, token: people.foreign.credentials.token },
        serverIdentityId: reportHomeId, getAccountEncryptionMode: async () => mode });
      const { artifactId, bodyVersion } = oldPair!.before.address;
      await expect(inReportHome(() => refused.readRevisionContent(artifactId, { bodyVersion }))).resolves.toBeNull();
    }
    expect(newView).toMatchObject({ machineId: newMachine,
      baselineReadings: cannotMeasureRetained ? [] : [{ reading: { value: 14 }, source: { invocation: { runId: newId } } }] });
    if (usesRetained && !cannotMeasureRetained) {
      expect(newView.retainedBaseline?.readings).toMatchObject([
        { reading: { value: 8 }, source: { revision: retainedRevision, invocation: { runId: newId } } },
      ]);
    }
    if (!usesRetained) expect(newView.retainedBaseline).toBeUndefined();
    if (cannotMeasureRetained) {
      expect(realized).toEqual([kept]);
      expect(reopened.result).toBeUndefined();
      expect(newView.attempts).toEqual([]);
      expect(newView.retainedBaseline?.step.reason).toMatchObject({ code: 'committed_revision_unavailable' });
      expect(h.sessionInputs.filter(row => row.stepId === 'build')).toHaveLength(1);
    } else {
      const startingRevisions = usesRetained ? [...startingSamples.map(sample => sample.revision), retainedRevision] : [today, today];
      expect(realized.slice(0, startingRevisions.length)).toEqual(startingRevisions);
      const nextBuild = h.sessionInputs.filter(row => row.stepId === 'build')[withReport ? 2 : 1]?.text;
      if (intent === 'another_round') expect(nextBuild).toContain(priorLesson);
      else expect(nextBuild).not.toContain(priorLesson);
      if (usesRetained && !moved) expect(newView.attempts).toHaveLength(withReport ? 2 : 1);
      if (third?.stop) {
        expect(reopened).toMatchObject({ run: { machineId: newMachine, state: 'cancelled' } });
        expect(reopened.result).toBeUndefined();
      } else {
        expect(reopened).toMatchObject({ run: { machineId: newMachine, state: 'succeeded' },
          result: { keptVersion: third ? { status: 'none' } : { status: 'kept', revision: usesRetained && !moved ? kept : next } } });
        if (third) expect(reopened.result).not.toHaveProperty('continuationRevision');
      }
    }

    if (third) {
      const thirdId = '00000000-0000-4000-8000-000000000ec2';
      const secondSnapshot = h.openRetainedSnapshot(newId);
      const again = prepareWorkflowRunStartV1({ definition: secondSnapshot.authoredDefinition, acceptedContext: secondSnapshot,
        replay: { runId: newId, ...(third.fresh ? {} : { intent: 'another_round' }) } });
      const computer = third.moved ? birth('other-machine', 'replacement-computer') : firstBirth;
      await start({ runId: thirdId, source: again.source, inputs: again.inputs }, computer);

      const thirdStart = third.fresh ? [todayOnTarget] : startingSamples;
      const thirdSamples = [...thirdStart, { revision: next, value: 5 }, { revision: next, value: 5 }];
      sampleQueue.push(...thirdSamples);
      round = 3;
      realized.length = 0;
      const beforeThird = observed.length;
      await h.store.commitFrontier({ nextBlockOrdinal: 0 });
      await expect(h.runRetained(thirdId)).resolves.toMatchObject({ state: 'succeeded' });
      const thirdResult = await open(thirdId);
      const thirdView = await project(thirdResult.run);
      if (third.fresh) {
        expect(thirdView.retainedBaseline).toBeUndefined();
      } else {
        expect(thirdView.retainedBaseline?.readings).toMatchObject([
          { reading: { value: 8 }, source: { revision: kept, invocation: { runId: thirdId } } },
        ]);
      }
      expect(observed.slice(beforeThird)).toEqual(thirdSamples.map(row => ({ machineId: computer.machineId, ...row })));
      const thirdRevisions = [...thirdStart.map(sample => sample.revision), third.fresh ? today : kept];
      expect(realized.slice(0, thirdRevisions.length)).toEqual(thirdRevisions);
      const thirdBuild = h.sessionInputs.filter(row => row.stepId === 'build')[2]?.text;
      if (third.fresh) expect(thirdBuild).not.toContain(secondLesson);
      else expect(thirdBuild).toContain(secondLesson);
    }

    if (target === 'replacement' && intent === 'another_round') {
      const replacementRun = h.openRetainedSnapshot(newId);
      const again = prepareWorkflowRunStartV1({ definition: replacementRun.authoredDefinition, acceptedContext: replacementRun,
        replay: { runId: newId } });
      const againId = '00000000-0000-4000-8000-000000000ec2';
      await start({ runId: againId, source: again.source, inputs: again.inputs }, birth(newMachine, 'replacement-computer'));
      expect(h.openRetainedSnapshot(againId).inputs[WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1]).toBeNull();
    }
  // Plays up to three whole experiments with real Git worktrees: 32 to 53 seconds on a busy computer.
    // Three whole rounds with restarts: 50 s on a free computer, up to 100 s on a busy one.
  };


export const buildExperimentIdeasRows = {
  experimentIdeas: ['finish',
  ],
  experimentIdeasRecovery: [ 'restart', 'stop', 'step stop', 'home-reconnect', 'peer-refusal',
  ],
} as const;

export const buildExperimentIdeasCase: (scenario: typeof buildExperimentIdeasRows[keyof typeof buildExperimentIdeasRows][number]) => Promise<void> =
  async scenario => {
    const peerOutage = scenario === 'home-reconnect';
    const peerRefusal = scenario === 'peer-refusal';
    const finishRound = scenario === 'finish' || peerOutage || peerRefusal;
    let connection: ReturnType<HomeReadConnection['read']> = { phase: 'online', lastConnectedAt: 1 };
    const listeners = new Set<(state: typeof connection) => void>();
    const homeReadConnection: HomeReadConnection = {
      read: () => connection,
      subscribe(listener) {
        listeners.add(listener);
        listener(connection);
        return () => { listeners.delete(listener); };
      },
    };
    let failedReads = 0;
    let interruptedPeer: string | undefined;
    const ideas = ['Batch the requests', 'Stream the small result', 'Index published prices'];
    const followUps = ['Delay the refresh', 'Reuse the last preview'];
    const collection = [...ideas, ...followUps].map((name, index) => ({
      name, reason: `Reason for ${name}`, group: index < 3 ? 'Send less' : 'Do it later',
    }));
    const builds: string[] = [];
    const slow = Promise.withResolvers<void>();
    const measuringFirst = Promise.withResolvers<void>();
    const interruption = new AbortController();
    const snapshots = () => h.store.list().filter(row => row.blockId === 'first-reading' && row.lifecycle === 'completed');
    let waitingSlow = false;
    let stoppedSessionId: string | undefined;
    let sample = 0;
    let activeMeasurements = 0;
    let simultaneousMeasurements = 0;
    let session = 0;
    const runId = '00000000-0000-4000-8000-000000000ecb';
    const h = harness({
      originalCommittedRevision: 'a'.repeat(40),
      bypassCommandApprovals: true,
      ...(peerOutage || peerRefusal ? {
        homeReadConnection,
        beforeWorkflowStorage: operation => {
          if (operation.operation !== 'invocations.list' || !operation.invocationId) return;
          const peerReading = h.store.list().find(row => row.recordId === operation.invocationId
            && row.blockId === 'peer-lessons' && row.lifecycle === 'admitting');
          const item = peerReading?.path.scope.at(-1);
          if (!interruptedPeer && peerReading && (!peerRefusal || (item?.kind === 'iteration' && item.index === 1))) {
            interruptedPeer = peerReading.recordId;
            if (peerRefusal) throw Object.assign(new Error('Home refused the read'), { response: { status: 403 } });
            connection = { ...connection, phase: 'offline' };
            listeners.forEach(listener => listener(connection));
            setImmediate(() => {
              connection = { ...connection, phase: 'online', lastConnectedAt: 2 };
              listeners.forEach(listener => listener(connection));
            });
          }
          if (connection.phase === 'offline' && operation.invocationId === interruptedPeer) {
            failedReads++;
            throw Object.assign(new Error('Home stopped'), { code: 'ECONNREFUSED' });
          }
        },
      } : {}),
      freshSessionId: () => `candidate-session-${++session}`,
      onFreshSessionStart: () => {},
      ...(scenario === 'restart' ? { onInvocationCommitted: row => {
        if (row.blockId === 'first-reading' && row.lifecycle === 'completed'
          && snapshots().length === 2) interruption.abort();
      } } : {}),
      workspaceScm: {
        verifyRecordedWorkspace: async () => 'available',
        realizeWorktree: async ({ displayName }) => ({
          directory: '/repo/worktrees/' + displayName, checkoutRootPath: '/repo/worktrees/' + displayName, branchName: displayName,
        }),
      },
      reply: (sessionId, stepId) => scenario === 'step stop' && stepId === 'build' && sessionId === stoppedSessionId
        ? { kind: 'cancelled', stoppedByPerson: true }
        : undefined,
      session: async (id, input): Promise<JsonValue> => {
        if (id === 'rank-ideas') return { ideas: scenario === 'finish' ? collection : collection.slice(0, 3) };
        if (id === 'refine') return { idea: ideas[1], change: 'A refined version', lesson: 'Use only published prices' };
        const idea = ideas.find(value => input.text.includes(value) && !builds.includes(value)) ?? (scenario === 'finish' && followUps.every(value => input.text.includes(value)) ? followUps[0] : 'Small follow-up');
        builds.push(idea);
        if (idea === ideas[1]) {
          waitingSlow = true;
          await (finishRound ? measuringFirst.promise : slow.promise);
        }
        // A bad Agent result settles as a failed build before any measurement.
        if (idea === ideas[2]) return {};
        return { idea, change: 'Fix the read path', lesson: `Lesson for ${idea}` };
      },
      machineCommandRun: async () => {
        const index = sample++;
        simultaneousMeasurements = Math.max(simultaneousMeasurements, ++activeMeasurements);
        if (finishRound && index === 1) {
          measuringFirst.resolve();
          await vi.waitFor(() => expect(h.store.list().filter(row => row.blockId === 'build'
            && row.lifecycle === 'completed')).toHaveLength(2));
        }
        if (finishRound && index === 2) {
          await vi.waitFor(() => expect(snapshots().map(row => row.result)).toContainEqual(
            expect.objectContaining({ idea: ideas[0], deadEnd: false })));
        }
        activeMeasurements--;
        return { exitCode: 0, stdout: '', stderr: '', report: {
          revision: Math.min(10 + index, 15).toString(16).repeat(40),
          environment: 'browser', runner: workspace.machineId,
          reading: { kind: 'value', measure: 'p95', subject: 'price', unit: 's',
            period: { from: 0, to: 1 }, value: index === 0 ? 10 : 7, coverage: 'complete' },
        } };
      },
    });
    const snapshot = await accepted(builtin('improve-through-experiments'), {
      objective: 'Reduce price page latency', measurement: './latency-suite',
      conditions: [{ kind: 'measure', id: 'speed', name: 'Page latency', measure: 'p95', unit: 's',
        subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }],
      // Two real rounds took 70–97 seconds on loaded workers.
      mode: 'keep_trying', boldness: 'big_steps', maxTries: 4, maxElapsedMs: 3_600_000,
    });
    h.retainSnapshot(runId, snapshot);
    const running = scenario === 'restart'
      ? h.runAccepted(snapshot, true, runId, interruption.signal).catch(error => {
        if (!(error instanceof Error) || error.message !== 'runtime_interrupted') throw error;
        return { state: 'interrupted' as const };
      }) : h.runRetained(runId);
    const overlapped = vi.waitFor(() => {
        expect(waitingSlow).toBe(true);
        expect(snapshots().map(row => row.result)).toEqual(expect.arrayContaining([
          expect.objectContaining({ idea: ideas[0], deadEnd: false }),
          expect.objectContaining({ idea: ideas[2], deadEnd: true }),
        ]));
      }, { timeout: 10_000 });
    try {
      await Promise.race([
        overlapped,
        running.then(result => {
          if (scenario === 'restart' && result.state === 'interrupted') return overlapped;
          throw new Error(`The round ended before both peer results settled: ${JSON.stringify(result)}`);
        }),
      ]);
      if (scenario === 'step stop') {
        stoppedSessionId = h.sessionInputs.find(input => input.stepId === 'build' && input.text.includes(ideas[1]!))?.sessionId;
        expect(stoppedSessionId).toBeDefined();
      }
      if (scenario === 'stop') {
        const ui: ActionExecutorContext = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
          runtimeAccountId: 'account', serverId: 'home', bypassApprovals: true };
        await expect(h.executeAction(WORKFLOW_RUN_CANCEL_ACTION_ID_V1, { runId, expectedRevision: 1 }, ui))
          .resolves.toMatchObject({ ok: true, result: { intent: 'cancel_requested' } });
      }
    } finally {
      measuringFirst.resolve();
      slow.resolve();
    }
    if (scenario === 'stop') {
      await expect(running).resolves.toMatchObject({ state: 'cancelled' });
      expect(h.store.list().filter(row => row.blockId === 'evaluate' && row.lifecycle === 'completed')).toEqual([]);
      expect(builds).toHaveLength(3);
      return;
    }
    if (scenario === 'step stop') {
      await expect(running).resolves.toMatchObject({ state: 'succeeded' });
      expect(h.store.list().filter(row => row.blockId === 'build' && row.reason === 'stopped_by_person'))
        .toEqual([expect.objectContaining({ lifecycle: 'failed' })]);
      expect(h.store.list().some(row => row.blockId === 'evaluate' && row.lifecycle === 'completed')).toBe(true);
      expect(h.sessionInputs.some(input => input.stepId === 'refine' && input.sessionId === stoppedSessionId)).toBe(false);
      return;
    }
    if (scenario === 'restart') {
      expect(await running).toMatchObject({ state: 'interrupted' });
      const saved = snapshots().map(row => row.recordId);
      await expect(h.runRetained(runId)).resolves.toMatchObject({ state: 'succeeded' });
      expect(snapshots().map(row => row.recordId)).toEqual(expect.arrayContaining(saved));
    } else {
      await expect(running).resolves.toMatchObject({ state: 'succeeded' });
    }
    if (peerOutage) {
      expect(failedReads).toBeGreaterThan(0);
      expect(h.store.list().find(row => row.recordId === interruptedPeer)).toMatchObject({
        blockId: 'peer-lessons', lifecycle: 'completed',
      });
      expect(h.store.list().filter(row => row.lifecycle === 'outcome_uncertain')).toEqual([]);
    }
    const rounds = h.store.list().filter(row => row.blockId === 'evaluate' && row.lifecycle === 'completed');
    expect(rounds.map(row => row.result)).toMatchObject([{ versionsTried: 3 }, { versionsTried: 4 }]);
    if (scenario === 'finish') {
      expect(rounds.map(row => row.result)).toMatchObject([
        { remainingIdeas: collection.slice(3) }, { remainingIdeas: collection.slice(4) },
      ]);
      expect(builds.at(-1)).toBe(followUps[0]);
    }
    expect(builds).toEqual(expect.arrayContaining(ideas));
    expect(builds.filter(idea => idea === ideas[0] || idea === ideas[2])).toHaveLength(2);
    expect(new Set(builds)).toHaveProperty('size', 4);
    if (peerRefusal) {
      expect(h.store.list().find(row => row.recordId === interruptedPeer)).toMatchObject({
        blockId: 'peer-lessons', lifecycle: 'failed', reason: 'run_access_denied',
      });
      expect(rounds[0]?.result).toMatchObject({
        readings: expect.arrayContaining([expect.objectContaining({ reading: expect.objectContaining({ kind: 'value' }) })]),
        recentLessons: expect.arrayContaining([expect.stringContaining('run_access_denied')]),
      });
      return;
    }
    const buildInputs = h.sessionInputs.filter(input => input.stepId === 'build');
    expect(new Set(buildInputs.map(input => input.sessionId))).toHaveProperty('size', 4);
    const slowBuild = buildInputs.find(input => input.text.includes(ideas[1]!));
    expect(simultaneousMeasurements).toBe(1);
    const slowRefinement = h.sessionInputs.find(input => input.stepId === 'refine' && input.sessionId === slowBuild?.sessionId);
    expect(slowRefinement?.text).toContain(`Lesson for ${ideas[0]}`);
    expect(slowRefinement?.text).toContain(ideas[2]);
    expect(slowRefinement?.text).toContain('deadEnd');
    expect(h.sessionInputs.find(input => input.stepId === 'build' && input.sessionId === slowBuild?.sessionId)?.text)
      .not.toContain(ideas[0]);
  };
