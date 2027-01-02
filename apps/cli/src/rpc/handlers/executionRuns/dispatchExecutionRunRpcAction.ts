import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { DEFAULT_CODING_PROMPT_BEHAVIOR_V1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { resolveWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { canInheritExecutionRunParentRouteAcrossAgents, EXECUTION_RUN_INCOMPATIBLE_PARENT_CHOICE_MESSAGE, readExecutionRunParentChoiceModel, resolveExecutionRunAgentDefaultSelection } from '@/agent/runtime/bridges/executionRun/runtime/openInputs';
import { projectSessionSummaryV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { materializeWorkspaceRefForMachineRoot } from '@/workspaces/workspaceRefsV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { randomUUID } from 'node:crypto';
import { refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { isSideQuestionAsker } from '@/agent/executionRuns/profiles/sideQuestion/SideQuestionProfile';
import { bindAdmittedReviewRunPorts, bindRequesterReviewRunPorts } from '@/agent/executionRuns/profiles/review/reviewComments';
import { refuseExecutionRunOutsideCallerLimits, type ExecutionRunCallerLimits } from '@/agent/runtime/bridges/executionRun/callerLimits';
import { narrowWorkAuthority } from '@/agent/runtime/bridges/executionRun/takeExecutionRunInput';
import { SessionInputCausalPermissionAuthorityV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputCausalPermissionAuthorityV1';
import type { ExecutionRunRequestedBy, ExecutionRunReviewRoundCustody, ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { projectExecutionRunGetResponse } from '@/agent/runtime/bridges/executionRun/publicState';
import { projectRetainedExecutionRunResult, readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { resolveExecutionRunLaunchAuthority } from '@/agent/runtime/bridges/executionRun/requesterScope';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { readRestrictedReviewTurnBindingV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { startsEncryptedForeignRunV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { isAdmittedReviewStartBindingV1, isPlainRestrictedReviewNewRoundBindingV1, isScopedReviewStartBindingV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { bindReviewRoundTaskReturnV1, readReviewDocumentEditionV1 } from '@happier-dev/protocol/actions/executor/review/rounds';
import { readReviewEngineRunSelectionV1 } from '@happier-dev/protocol/actions/executor/review/engineRunSelection';
import { ReviewNativeNewRoundInputV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { deriveAdmittedDetachedReviewIdV1, isSealedLimitedTokenReviewIdV1, type ReviewEngineReviewerSelectionV1, type ReviewStartInput } from '@happier-dev/protocol/reviews/reviewStart';
import { ACTION_ID_FAMILIES_V1, EXECUTION_RUN_ACTION_ACTION_ID_V1, EXECUTION_RUN_ENSURE_ACTION_ID_V1, EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1, EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_SEND_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, isExecutionRunObservationActionIdV1, isKeptRunContinuationActionIdV1, isReviewRunStartActionIdV1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { readAdmittedAgentStarterV1 } from '@happier-dev/protocol/actions';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { refuseExecutionRunSendV1 } from '@happier-dev/protocol/actions/actionRefusalDiagnostic';
import { readRetainedCrewRunSetupV1 } from '@happier-dev/protocol/sessions/crews/crewRowStartAvailabilityV1';
import { ActionFailureCauseV1Schema, createActionExecuteFailureError, parseActionExecuteFailure, readUnexpectedActionErrorDiagnosticV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectExecutionRunChildChoiceV1, VOICE_RUNTIME_START_REFUSAL_PHASE } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { carryActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { resolveExecutionRunScope } from '@happier-dev/protocol/actions/executor/sessionScope';
import { isHomeAdmittedPresentUserHostInvocation, isOwnWorkflowStepV1, isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { deriveActionRequestActorV1, readActionWorkflowOriginRunIdV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { isActionEnabledByActionsSettings } from '@happier-dev/protocol/actions/actionSettings';
import { ExecutionRunEnsureOrStartRequestSchema, ExecutionRunEnsureRequestSchema, ExecutionRunActionRequestSchema, ExecutionRunSendRequestSchema } from '@happier-dev/protocol/execution/runs/index';
import { ExecutionRunCancelTurnRequestSchema } from '@happier-dev/protocol/execution/runs/cancelTurn';
import { ExecutionRunGetRequestSchema, ExecutionRunListRequestSchema, isExecutionRunActive, readExecutionRunStartRunCreation, withExecutionRunStartFailureDetails, ExecutionRunTransportErrorCodeSchema, type ExecutionRunStartFailureDetailsV1 } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { LaunchProfileRevisionV1Schema } from '@happier-dev/protocol/profiles/launchProfileRevisionSchemaV1';
import { ExecutionRunAuthoredLaunchOriginSchema, ExecutionRunStartAdmissionRequestSchema, isExecutionRunDraftLaunchOriginV1, readExecutionRunBackgroundTaskIdV1 } from '@happier-dev/protocol/execution/runs/startRequest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openSessionRunStartWorkKeyV1, SessionRunStartWorkKeyHandoffV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { withInstallationXWingIdentity } from '@/daemon/externalActions/openInstalledControllerCodec';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { canSaveOwnTokenReview, canUseLocalRuntimeReviewAccount, carriesNonLocalRequesterAuthority, projectRpcRequesterWorkAttribution, readAdmittedActionRequesterAccountId, withoutSessionOwnerReceipt } from '@/daemon/lifecycle/requesterWorkAttribution';
import { resolveHostRequesterAgentExecutionIdentity, selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { readClaimedWorkflowBootstrap, readClaimedWorkflowWorkProof, readDetachedWorkProof, readRetainedVerifiedExternalActionRequester, readScopedWorkIngress } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext, readRequesterReviewCodingPromptBehavior, readRequesterReviewKey, readRequesterReviewRoles, readRunRequesterAuthorization, readScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createPullRequestComparisonPageReader } from '@/scm/comparisons/readPullRequestComparisonPage';
import { executeScmSourceReadForRequester } from '@/scm/hostingProviders/resolveRefForHost';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { ExecutionRunTurnStreamCancelRequestSchema, ExecutionRunTurnStreamStartRequestSchema } from '@happier-dev/protocol/execution/runs/streaming';
import { readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveAgentDisplayTitle } from '@/agent/catalog/agentDisplayTitle';
import { resolveCatalogAgentConnectedAccountServiceIds } from '@/agent/catalog/registry';
import { ExecutionRunTurnStreamReadRequestSchema, readBackgroundRunAgentTargetV1, startsRunOnAgentDefaultAccountV1 } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { isExecutionRunWaitingForReopen, normalizeExecutionRunWaitTimeoutMs, waitForExecutionRunTerminal } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import { ProviderErrorCodeV1Schema, ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { PromptStackPreparationError } from '@happier-dev/protocol/prompts/library/promptStackArtifactHeaderV1';
import { projectAccountRoleActionRefusalV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { resolveExecutionRunImplicitRoleIdV1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { createRoleLeftOutFailureV1 } from '@happier-dev/protocol/prompts/roles/roleLeftOutV1';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { ScmDiffSummaryErrorCodeSchema } from '@happier-dev/protocol/scm/diffSummary';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { ActionExecutorDeps, ActionExecutorContext, ActionExecuteResult, RuntimeActionIdV1, SessionInputCausalPermissionAuthorityV1, RequiredSessionTeamCredentialV1 } from '@happier-dev/protocol';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { isRuntimeActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { isAgentStartActionV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { AGENT_START_REFUSAL_CODES_V1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { WorkflowTargetUnavailableReasonV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isRecord, readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { TaskResourceAddressV1Schema } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import type { SimulatorPreviewRoutes } from '@/daemon/devices/simulator/previewRoutes.types';
import type { BrowserDaemonControlRoutes } from '@/daemon/browser/control/routes';
import type { BrowserContextRoutes } from '@/daemon/browser/context/routes';
import type { BrowserAutomationRoutes } from '@/daemon/browser/automation/routes';
import type { BrowserRecordingRoutes } from '@/daemon/browser/recording/routes';
import type { BrowserDiagnosticsActionRoutes } from '@/daemon/browser/diagnostics/actionRoutes';
import type {
  BrowserRecordingComposerAttachInput,
  BrowserRecordingComposerAttachResult,
} from '../../../daemon/recording/attachToComposer';
import type { LocalServicesRuntimeActionRoutes } from '@/daemon/local/services/actions/runtimeActionExecutor';
import type { DaemonPeerMediationObservabilityRuntimeActionContext } from '@/daemon/peer/mediation/observability/runtimeActionExecutor';
import { createDaemonRuntimeActionExecutor, type BrowserUiAutomationRouteOwner } from '@/daemon/runtimeActionExecutor';
import {
  resolveExecutionRunIntentPolicy,
  resolveExecutionRunStartBoundedTimeoutMs,
  validateExecutionRunStartIntentPolicy,
  type ExecutionRunPolicy,
} from '@/agent/executionRuns/policy/executionRunPolicy';
import type { ExecutionRunHostBridgeContract, ExecutionRunRequestBridgeContract } from '@/agent/runtime/bridges/executionRun/executionRunBridgeContract';
import {
  resolveExecutionRunRuntimeBackendId,
  resolveExecutionRunRuntimeBackendTarget,
} from '@/agent/runtime/bridges/executionRun/backendTargets';
import { VoiceAgentError } from '@/agent/voice/agent/VoiceAgentManager';
import { resolveReviewExecutionRunIntentInput } from '@/agent/reviews/resolveReviewExecutionRunIntentInput';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';
import { normalizeServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { bindRequesterSessionCredentialScope } from '@/persistence';
import { takeRunStartHandoverForSession, type HeldReviewRunKey } from '@/daemon/sessionEncryption/reviewRunKeyHandover';
import type { RunStartEnvironmentV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { readReviewRunRequestV1, ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import {
  createActionSettingsProvider,
  readBoundCliApprovalProfile,
  type RuntimeActionSettingsProvider,
} from '@/settings/actionsSettingsProvider';
import { needsKnownAccountSettings } from '@/settings/accountSettings/unreadAccountSettings';
import { projectProtectedSessionRunSettings, type ProtectedSessionRunSettings } from '@/agent/runtime/lifecycle/sessionHostRequesterSettings';
import type { ExecutionRunPermissionRequestStore } from '@/agent/runtime/bridges/executionRun/executionRunPermissionResponseTarget';
import {
  readExecutionRunWorkflowObservationSink,
} from '@/agent/runtime/bridges/executionRun/executionRunWorkflowObservation';
import { logger } from '@/ui/logger';
import { readExecutionRunErrorCode, readExecutionRunErrorMessage, readTeamCredentialRefusal } from '@/agent/runtime/bridges/executionRun/errors';
import { CONNECTED_SERVICE_BINDING_UNSUPPORTED } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createRequesterSettingsUnavailableError } from '@/settings/secrets/savedSecretOperationContext';

import { buildActionExecutorContextForRpc, type RpcActionExecutor, type RpcActionExecutorContext } from '../_actionDispatchAdapter';
import { admitSharedSessionRunSelection } from './admitSharedSessionRunSelection';
import type { ExecutionRunStartCaller } from '@/agent/runtime/bridges/executionRun/executionRunBridgeContract';
import { saveAndTakeDelegatedRunTask } from './saveAndTakeDelegatedRunTask';
import type { ExecutionRunRpcHandlerContext } from './registerExecutionRunRpcHandlers';
import type { ExecutionRunProjectLaunchContext } from '@/agent/runtime/registry/engineRegistryTypes';

export type ExecutionRunRpcApprovalDeps = Pick<
  ActionExecutorDeps,
  | 'approvalsCreate'
  | 'approvalsGet'
  | 'approvalsList'
  | 'approvalsResolveBlockingDecision'
  | 'approvalsUpdate'
  | 'approvalsWaitForDecision'
  | 'isApprovalExecutionOriginCurrent'
  | 'reviewCommentAction'
  | 'reviewRecords'
>;

type ExecutionRunRpcFailure = Readonly<{
  ok: false;
  error: string;
  errorCode: string;
  details?: unknown;
  failureCause?: ActionFailureCauseV1;
}>;

/** Consume the signed Account-host invocation; neither Run input nor Session origin supplies it. */
function readAdmittedVoiceRunActionInvocation(context: ActionExecutorContext | undefined, actionId: 'execution.run.start' | 'execution.run.ensure' | 'execution.run.ensure_or_start') {
  const binding = context?.externalActionExecutionAuthorization?.binding;
  if (!binding || !('authentication' in binding) || binding.authentication.kind !== 'account'
    || binding.actionId !== actionId || binding.sessionActionOrigin || binding.sessionActionSource || binding.workflowActionOrigin
    || context?.surface !== 'voice' || context.actionCaller?.kind !== 'host') return undefined;
  return { caller: { kind: 'host' as const }, surface: 'voice' as const,
    authority: context.authority ?? 'account_automation' as const };
}

function executionRunSetupFailure(error: unknown, providerFallback?: string): ExecutionRunRpcFailure {
  const refusal = parseActionExecuteFailure(error);
  if (refusal) return refusal;
  const providerCode = ProviderErrorCodeV1Schema.safeParse(
    error && typeof error === 'object' && 'code' in error ? error.code : undefined,
  );
  const provider = ProviderErrorV1Schema.safeParse(error);
  return {
    ok: false,
    errorCode: providerCode.success ? providerCode.data : 'execution_run_failed',
    error: error instanceof Error ? error.message : providerCode.success ? providerFallback ?? providerCode.data : 'Execution setup failed',
    ...(provider.success && provider.data.failureCause ? { failureCause: provider.data.failureCause } : {}),
  };
}

/** The Agent and model a changed reviewer runs on, in the shape caller limits read. */
function readChangedReviewRun(reviewer: ReviewEngineReviewerSelectionV1) {
  const selection = readReviewEngineRunSelectionV1(reviewer.engineId, reviewer);
  if (!selection) return {};
  const { runnerAgentTarget, modelId, teamCredentialModel } = selection;
  const backendTarget = resolveExecutionRunRuntimeBackendTarget(selection.backendTarget);
  const modelSelection = selection.modelSelection ?? undefined;
  return { ...(backendTarget ? { backendTarget } : {}), launch: { runnerAgentTarget, modelId, modelSelection, teamCredentialModel } };
}

/** A caller's own turn: Voice belongs to the present user, not its opener, and any Run to a caller whose limits cover it. */
export function admitExecutionRunCallerTurn(
  run: Parameters<typeof refuseExecutionRunOutsideCallerLimits>[0],
  authority: ActionExecutorContext['authority'],
  caller: ExecutionRunCallerLimits | undefined,
): ExecutionRunRpcFailure | null {
  return run.intent === 'voice_agent' && authority !== 'present_user'
    ? { ok: false, errorCode: 'execution_run_not_allowed', error: 'Voice turns require present-user authority' }
    : refuseExecutionRunOutsideCallerLimits(run, caller);
}
/**
 * Grants the Team visibility a Session-owned Run's selected resource requires,
 * through the Session access owner, after the user confirmed it. The Run keeps
 * its own selection; the parent Session's model and binding are never touched.
 */
export type GrantAttachedRunTeamVisibility = (input: Readonly<{
  sessionId: string;
  teamId: string;
  requiredTeamCredential: RequiredSessionTeamCredentialV1;
  signal?: AbortSignal;
}>) => Promise<Readonly<{ ok: true } | ExecutionRunRpcFailure>>;
// The host bridge owns what a started run reports; this dispatcher only marks
// the successful case, so it reads that shape back instead of restating it.
type ExecutionRunStartResult =
  | (Readonly<{ ok: true }> & Awaited<ReturnType<ExecutionRunHostBridgeContract['start']>>)
  | ExecutionRunRpcFailure;

type ExecutionRunRpcActionDepsParams = Readonly<{
  manager: ExecutionRunRequestBridgeContract;
  context: ExecutionRunRpcActionContext;
  policy: ExecutionRunPolicy;
  isExecutionRunsEnabled: () => boolean;
  registrationEnvironment?: NodeJS.ProcessEnv;
  actionsSettingsProvider?: RuntimeActionSettingsProvider;
  approvalDeps?: Partial<ExecutionRunRpcApprovalDeps>;
}>;

type ExecutionRunRpcActionContext = Pick<ExecutionRunRpcHandlerContext, 'machineId' | 'readHomeServerIdentityId' | 'guestSessionRequesterAccountId'> & Readonly<{
  /** Installed host Account whose Review ports this registration holds. */
  runtimeAccountId?: string;
  projectLaunchContext?: import('@/agent/runtime/registry/engineRegistryTypes').ExecutionRunProjectLaunchContext;
  projectSetupOperation?: import('@/workspaces/projectSetup/projectSetupExecution').ProjectSetupOperationContext;
  /** The handler's fixed authoritative scope; null is the daemon detached scope. */
  sessionId: string | null;
  cwd: string;
  resolveProjectLaunchContext?: (context: RpcActionExecutorContext) => Promise<ExecutionRunProjectLaunchContext | null>;
  serverId?: string;
  serverUrl?: string;
  budgetRegistry?: unknown;
  browserControl?: BrowserDaemonControlRoutes | null;
  browserContext?: BrowserContextRoutes | null;
  browserAutomation?: BrowserAutomationRoutes | null;
  getBrowserUiAutomation?: () => BrowserUiAutomationRouteOwner | null;
  browserDiagnostics?: BrowserDiagnosticsActionRoutes | null;
  browserRecording?: BrowserRecordingRoutes | null;
  // Canonical composer/session-media attach owner for finalized browser recordings. When
  // present, the `browser.recording.attachToComposer` leaf routes the recording's reference-only
  // mediaRef here; absent, the attach leaf stays fail-closed (`browser_recording_route_unavailable`).
  attachBrowserRecordingToComposer?: (
    input: BrowserRecordingComposerAttachInput,
  ) => Promise<BrowserRecordingComposerAttachResult>;
  localServices?: LocalServicesRuntimeActionRoutes | null;
  simulatorPreview?: SimulatorPreviewRoutes | null;
  // PMS-WIRE: the shared peer-mediation observability store + daemon scope, handed across the Api
  // provider bridge from the machine-sync bootstrap (write-path owner) so the read-path executor
  // here returns LIVE flow counters rather than a separate, empty store.
  peerMediationObservability?: DaemonPeerMediationObservabilityRuntimeActionContext | null;
  getServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined;
  resolveAccountSettings?: ExecutionRunRpcHandlerContext['resolveAccountSettings'];
  readRetainedCrewRunStarts?: ExecutionRunRpcHandlerContext['readRetainedCrewRunStarts'];
  readProtectedRunSettings?: ExecutionRunRpcHandlerContext['readProtectedRunSettings'];
  readGuestHelperRunSettings?: ExecutionRunRpcHandlerContext['readGuestHelperRunSettings'];
  /** Session-owned Run listing dependency, injected by the runtime principal owner. */
  sessionList?: ActionExecutorDeps['sessionList'];
  /** Exact target-host role/context owner for a present-user start. */
  resolveAgentStartContext?: ExecutionRunRpcHandlerContext['resolveAgentStartContext'];
  readPromptCredentials?: () => Promise<import('@/persistence').StoredCredentials | null>;
  resolveOwnAccountActionExecutor?: ExecutionRunRpcHandlerContext['resolveOwnAccountActionExecutor'];
  getSessionMetadata?: ExecutionRunRpcHandlerContext['getSessionMetadata'];
  /** In-process child of an already admitted attached Action. */
  attachedRequesterAuthorization?: ActionExecutorContext['externalActionExecutionAuthorization'];
  /** Replay summary uses the containing Run's admission, before it has a Run ID. */
  admittedReplayRequester?: Pick<Parameters<ExecutionRunHostBridgeContract['start']>[0],
    'admittedAccountId' | 'admittedWithoutAccount' | 'requesterWorkAttributionV1' | 'nativeRequester' | 'guestWorkKey'>;
  readRequesterNativeOfferedModel?: ExecutionRunRpcHandlerContext['readRequesterNativeOfferedModel'];
  readRequesterWorkAttributionV1?: () => Promise<import('@/daemon/lifecycle/requesterWorkAttribution').RequesterWorkAttributionV1 | null>;
  /** Session access owner for a Run's consented Team visibility requirement. */
  grantAttachedRunTeamVisibility?: GrantAttachedRunTeamVisibility;
}>;

function executionRunsDisabled(): ExecutionRunRpcFailure {
  return { ok: false, error: 'Execution runs feature disabled', errorCode: 'execution_run_not_allowed' };
}

function invalidParams(): ExecutionRunRpcFailure {
  return { ok: false, error: 'Invalid params', errorCode: 'execution_run_invalid_action_input' };
}

function executionRunNotFound(): ExecutionRunRpcFailure {
  return { ok: false, error: 'Not found', errorCode: 'execution_run_not_found' };
}

function executionRunScopeMismatch(): ExecutionRunRpcFailure {
  return { ok: false, error: 'Execution-run scope does not match this daemon handler', errorCode: 'execution_run_scope_mismatch' };
}

function runtimeActionResultToExecutionRunActionResponse(
  result: ActionExecuteResult,
): Readonly<{ ok: true; result: unknown } | { ok: false; errorCode: string; error: string; details?: unknown }> {
  return result.ok
    ? { ok: true, result: result.result }
    : result;
}

function readParentRef(raw: unknown, key: 'parentRunId' | 'parentCallId'): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return '';
  }
  const value = (raw as Record<string, unknown>)[key];
  return typeof value === 'string' ? value.trim() : '';
}

async function unsupportedActionDependency(): Promise<never> {
  throw new Error('action_not_supported_in_execution_run_rpc');
}

// Detached execution-run hosts admit no Session corpus, so `session.list` fails with the
// canonical typed SessionListActionResult failure instead of a thrown generic action error.
async function unsupportedSessionListDependency(): Promise<Readonly<{
  ok: false;
  errorCode: 'unsupported_action';
  error: 'unsupported_action:session.list';
}>> {
  return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.list' };
}

function readPermissionRequestStore(value: unknown): ExecutionRunPermissionRequestStore | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.publishRequest === 'function'
    && typeof candidate.publishRequestAndWait === 'function'
    && typeof candidate.registerResponseTargetHandler === 'function'
    ? value as ExecutionRunPermissionRequestStore
    : null;
}

const runInvocation = Symbol('runInvocation');
type RunInvocation = Pick<ExecutionRunRpcActionContext, 'projectLaunchContext' | 'projectSetupOperation'> & Readonly<{
  protectedSettings?: ProtectedSessionRunSettings;
  requesterQualification?: RunRequesterQualification;
  /** The Discussion key this Session's daemon left for exactly this Review request. */
  heldReviewRunKey?: HeldReviewRunKey;
  admittedSessionRunWorkKey?: string;
  heldStartEnvironment?: RunStartEnvironmentV1;
  admittedGuestStart?: boolean;
  brokeredSessionRequesterAccountId?: string;
  admittedScopedReviewAccountId?: string;
  /** The admission this guest's Review started with. A follow-up or another round of it goes on under it. */
  keptReviewAdmission?: ExternalActionExecutionAuthorizationV1;
  admittedRestrictedStart?: ActionExecutorContext['admittedRestrictedSessionRunStart'];
  appliedSessionSelection?: ExecutionRunStartCaller['appliedSessionSelection'];
}>;
const personRunStarterAccountId = Symbol('personRunStarterAccountId');
type RunRequesterQualification = Readonly<{
  hasAdmittedRequester: boolean;
  carriedRequester: ReturnType<typeof projectRpcRequesterWorkAttribution>;
  nativeRequester: Parameters<ExecutionRunHostBridgeContract['start']>[0]['nativeRequester'];
}>;

type RunInvocationContext = ActionExecutorContext & Readonly<{
  [runInvocation]?: RunInvocation;
  [personRunStarterAccountId]?: string;
}>;

/** The Account a Run is admitted for. This Session's owner receipt names the host's own Account. */
function readRunAdmission(
  sessionId: string | null,
  caller: RpcActionExecutorContext | undefined,
  authorization?: ActionExecutorContext['externalActionExecutionAuthorization'],
): Pick<ExecutionRunReviewRoundCustody, 'admittedAccountId' | 'admittedWithoutAccount'> {
  const request = withoutSessionOwnerReceipt(sessionId, caller);
  const { rpcSessionAuthorization: receipt, ...withoutReceipt } = request ?? {};
  const admittedAccountId = readAdmittedActionRequesterAccountId(request, authorization) ?? null;
  // A Home that names the owner never sends a start with only this receipt.
  return { admittedAccountId, admittedWithoutAccount: admittedAccountId === null && readRunSessionWriteReceipt(sessionId, receipt)
    && !carriesNonLocalRequesterAuthority(withoutReceipt) ? 'session_receipt' : undefined };
}

/**
 * Whose accounts a Run started by another Run's Agent works on, when that Run is kept off this Machine's own sign-in.
 * Its Agent speaks through the Session, so its call names the owner whoever asked. Only the owner's own request does.
 */
function readCallingRunRequester(
  callingRun: ExecutionRunState | null,
  caller: RpcActionExecutorContext | undefined,
  runtimeAccountId: string | undefined,
): ExecutionRunState | undefined {
  if (!callingRun || resolveExecutionRunLaunchAuthority({ run: callingRun, installedAccountId: runtimeAccountId }) !== 'requester') return undefined;
  const asker = caller?.actionRequestAttributionV1?.requester?.accountId;
  return asker !== undefined && asker === runtimeAccountId ? undefined : callingRun;
}

function readRunSessionWriteReceipt(sessionId: string | null, receipt: RpcActionExecutorContext['rpcSessionAuthorization']) {
  return sessionId !== null && receipt?.kind === 'session.write' && receipt.sessionId === sessionId ? receipt : undefined;
}

function isPresentSessionOwnerRunRequest(
  host: ExecutionRunRpcActionContext,
  caller: RpcActionExecutorContext | undefined,
): caller is RpcActionExecutorContext {
  const { rpcSessionAuthorization, ...withoutReceipt } = caller ?? {};
  return readRunSessionWriteReceipt(host.sessionId, rpcSessionAuthorization)?.authority === 'sessionOwner'
    && caller?.surface === 'rpc' && caller.authority === 'present_user'
    && (!caller.actionCaller || caller.actionCaller.kind === 'host')
    && !host.attachedRequesterAuthorization && !carriesNonLocalRequesterAuthority(withoutReceipt);
}

/** Start and Send read the turn's requester separately from Run custody. */
function readRunRequestAttribution(
  host: ExecutionRunRpcActionContext,
  sessionId: string | null,
  caller: RpcActionExecutorContext | undefined,
  admittedAccountId: string | null | undefined,
): ExecutionRunRequestedBy {
  if (caller?.actionRequestAttributionV1) return caller.actionRequestAttributionV1;
  const origin = caller?.sessionActionOrigin;
  if (origin?.actionRequestAttributionV1) return origin.actionRequestAttributionV1;

  const receipt = readRunSessionWriteReceipt(sessionId, caller?.rpcSessionAuthorization);
  const ownerReceipt = receipt?.authority === 'sessionOwner';
  const { runtimeAccountId } = host;
  const ownerPresent = !origin && caller?.authority === 'present_user' && !!runtimeAccountId
    && (ownerReceipt || (!receipt && admittedAccountId === runtimeAccountId));
  if (ownerPresent) return 'account_owner';

  const requester = ownerReceipt ? (origin ? null : runtimeAccountId
      ?? (isPresentSessionOwnerRunRequest(host, caller) ? host.guestSessionRequesterAccountId : undefined))
    : receipt ? caller?.actingAccountId
    : admittedAccountId !== runtimeAccountId ? admittedAccountId : null;
  const serverId = receipt ? host.readHomeServerIdentityId?.() : host.serverId;
  if (!sessionId || !serverId || (!receipt && !requester)) return 'not_named';

  // An unattributed owner Agent starts a fresh unnamed turn, even after a guest.
  return { requestRef: caller?.actionRequestId ?? randomUUID(),
    requester: requester ? { serverId, accountId: requester } : null,
    ...(requester || ownerReceipt ? {} : { fromAnotherPerson: true }),
    persona: { serverId, sessionId }, origin: null };
}

function readDetachedRunInputActor(
  caller: RpcActionExecutorContext | undefined,
  actionId: Parameters<typeof deriveActionRequestActorV1>[1],
  ownerAccountId: string | null | undefined,
  requestedBy: ExecutionRunRequestedBy,
) {
  if (!caller) return undefined;
  const actor = deriveActionRequestActorV1(caller, actionId);
  if (actor?.actorKind === 'agent' || actor?.actorKind === 'workflow') return actor;
  if (caller.agentAuthoredContent) return undefined;
  return actor ?? (requestedBy === 'account_owner' && ownerAccountId
    ? { actorKind: 'person' as const, accountId: ownerAccountId } : undefined);
}

/** The owner's own request, unless something limits it, may do in the Session whatever the Session's mode allows once the Run reports back. */
function readRunRequestAuthority(
  requestedBy: ExecutionRunRequestedBy,
  caller: RpcActionExecutorContext | undefined,
  admitted: SessionInputCausalPermissionAuthorityV1 | undefined,
): Readonly<{ causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1 }> {
  if (admitted) return { causalPermissionAuthority: admitted };
  return requestedBy === 'account_owner' && caller?.callerPermissionMode === undefined && caller?.callerInputConstraints === undefined
    ? { causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } } : {};
}

/** A Run's next turn is handed one ceiling, so the mode its caller works in has to be part of it. */
function readRunTurnAuthority(options: Readonly<{
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1; effectiveCallerPermissionMode?: string;
}> | undefined): SessionInputCausalPermissionAuthorityV1 | undefined {
  const admitted = options?.causalPermissionAuthority;
  const mode = options?.effectiveCallerPermissionMode;
  return admitted && mode !== undefined ? narrowWorkAuthority(admitted, mode) : admitted;
}

/** The same answer for a Run call its host receives outside the Action executor. */
export function readRpcRunRequestedBy(host: ExecutionRunRpcActionContext, caller: Parameters<typeof buildActionExecutorContextForRpc>[0] | undefined): ExecutionRunRequestedBy {
  const context = buildActionExecutorContextForRpc({ ...caller });
  return readRunRequestAttribution(host, host.sessionId, context, readRunAdmission(host.sessionId, context).admittedAccountId);
}

function runDefaultAccountNotLent(agentId: Parameters<typeof resolveAgentDisplayTitle>[0] | undefined) {
  const agent = agentId ? resolveAgentDisplayTitle(agentId) ?? agentId : "this Agent";
  return { ok: false as const, errorCode: 'connected_account_not_lent', effectAttempted: false as const,
    error: `Your default AI account for ${agent} isn't known on this computer. Choose an AI account for the Run, or the Agent's own sign-in there.` };
}

/** Reconcile an attached start's admitted requester with this host. Launch consumes the result. */
async function qualifyAttachedRunRequester(
  host: ExecutionRunRpcActionContext,
  sessionId: string,
  caller: RpcActionExecutorContext | undefined,
  attachedRequesterAuthorization: ActionExecutorContext['externalActionExecutionAuthorization'],
): Promise<RunRequesterQualification | ExecutionRunRpcFailure> {
  const machineAdmission = caller?.machineAdmission ?? caller?.admittedHostWorkflowRequester;
  const localRoot = caller?.authenticatedLocalRootCustody;
  const binding = attachedRequesterAuthorization?.binding ?? caller?.callerInputAuthorization?.binding;
  const carriedRequester = projectRpcRequesterWorkAttribution(attachedRequesterAuthorization
    ? { callerInputAuthorization: attachedRequesterAuthorization } : caller, host.serverId);
  if (caller?.admittedWorkflowRunNativeRequester !== undefined) {
    return { hasAdmittedRequester: true, carriedRequester, nativeRequester: caller.admittedWorkflowRunNativeRequester };
  }
  const hasAdmittedRequester = !!(binding || machineAdmission || localRoot
    || caller?.requesterWorkAttributionV1 || caller?.requesterSessionBootstrap);
  if (!hasAdmittedRequester) return { hasAdmittedRequester, carriedRequester, nativeRequester: undefined };
  let nativeRequester: RunRequesterQualification['nativeRequester'] = null;
  const receiver = machineAdmission ?? binding ?? localRoot;
  const home = host.readHomeServerIdentityId?.();
  if (receiver && receiver.machineId === host.machineId) {
    const identity = resolveHostRequesterAgentExecutionIdentity(selectHostRequesterExecutionIdentity({
      actionContext: { ...caller, externalActionExecutionAuthorization: attachedRequesterAuthorization },
      hostHomeServerIdentityId: home === undefined ? binding?.serverIdentityId ?? localRoot?.serverIdentityId ?? null : home,
      hostCustodianAccountId: machineAdmission?.custodianAccountId ?? binding?.custodianAccountId ?? localRoot?.accountId,
      hostExecutionTarget: { machineId: receiver.machineId, installationId: receiver.installationId },
    }));
    if (identity.kind === 'isolated') nativeRequester = identity;
    // A protected runner's retained signed root was admitted only for this reconciliation.
    else if (readRetainedVerifiedExternalActionRequester(caller?.callerInputAuthorization)) {
      return { ok: false, errorCode: identity.reason, error: identity.reason };
    }
  }
  if (nativeRequester === null && (!receiver || receiver === binding) && carriedRequester && host.sessionId === sessionId) {
    // A local Session hop, or a start the Home signed for this Session, comes without a Machine receipt.
    // Reuse Session qualification only for its own authenticated principal.
    const sessionRequester = await host.readRequesterWorkAttributionV1?.();
    if (sessionRequester && sameStrictJsonValue(sessionRequester, carriedRequester)) nativeRequester = undefined;
  }
  return { hasAdmittedRequester, carriedRequester, nativeRequester };
}

function readRunInvocation(context?: ActionExecutorContext) {
  return (context as RunInvocationContext | undefined)?.[runInvocation];
}

/** This host stamps the admitted policy. Action input and transport cannot set the private invocation facts. */
function withHostActionsSettings<Context extends ActionExecutorContext>(
  provider: RuntimeActionSettingsProvider,
  context: Context,
  invocation?: RunInvocation,
) {
  return { ...context, [runInvocation]: invocation,
    actionsSettings: invocation?.protectedSettings?.actionsSettingsV1 ?? provider.getActionsSettings() };
}

type ExecutionRunRpcInstalledActionDeps = ActionExecutorDeps & Required<Pick<ActionExecutorDeps,
  'executionRunStart' | 'executionRunList' | 'executionRunGet' | 'executionRunWait' | 'executionRunAction'>>;

function isPersonRunStop(options: Parameters<NonNullable<ActionExecutorDeps['executionRunStop']>>[2]): boolean {
  return (options?.runtimeAccountContext?.authority ?? options?.authority) === 'present_user';
}

export function createExecutionRunRpcActionDeps(params: ExecutionRunRpcActionDepsParams): ExecutionRunRpcInstalledActionDeps {
  const actionsSettingsProvider = params.actionsSettingsProvider ?? createActionSettingsProvider();
  const ensureEnabled = (): ExecutionRunRpcFailure | null => params.isExecutionRunsEnabled()
    ? null
    : executionRunsDisabled();
  // One daemon composition owner serves execution-run actions and plugin API actions. This adapter
  // contributes the execution-run's routes, current UI owner and cached server-feature accessor.
  const runtimeActionExecute = createDaemonRuntimeActionExecutor({
    env: params.registrationEnvironment ?? sessionProcessEnvironment(),
    resolveRouteOwners: () => ({
      ...params.context,
      browserUiAutomation: params.context.getBrowserUiAutomation?.() ?? null,
    }),
    resolveServerFeaturesSnapshot: () => params.context.getServerFeaturesSnapshot?.(),
  });
  let actionDeps: ExecutionRunRpcInstalledActionDeps | null = null;
  let runtimeActionExecutorForRunActions: ReturnType<typeof createActionExecutor> | null = null;

  async function executeRuntimeActionFromRunAction(
    actionId: RuntimeActionIdV1,
    input: unknown,
    context: Readonly<{
      defaultSessionId: string;
      serverId?: string | null;
      authority?: ActionExecutorContext['authority'];
      actionCaller?: ActionExecutorContext['actionCaller'];
      actionRequestAttributionV1: ActionExecutorContext['actionRequestAttributionV1'];
      runtimeAccountId?: string;
      runtimeRunId?: string;
      actionRequestId?: string;
      externalActionCredential?: ActionExecutorContext['externalActionCredential'];
      externalActionExecutionAuthorization?: ActionExecutorContext['externalActionExecutionAuthorization'];
      signExternalActionApprovalInput?: ActionExecutorContext['signExternalActionApprovalInput'];
      externalActionTarget?: ActionExecutorContext['externalActionTarget'];
      defaultSessionMachineId?: string;
      callerPermissionMode?: string | null;
      approvalProfileId?: string | null;
      approvalProfileTeamOrGroupDerived?: boolean;
      causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
    }>,
    protectedSettings?: RunInvocation['protectedSettings'],
  ): Promise<ActionExecuteResult> {
    if (!actionDeps) {
      return { ok: false, errorCode: 'execution_run_failed', error: 'execution_run_action_executor_unavailable' };
    }
    runtimeActionExecutorForRunActions ??= createActionExecutor(actionDeps);
    return await runtimeActionExecutorForRunActions.execute(actionId, input, withHostActionsSettings(actionsSettingsProvider, {
      defaultSessionId: context.defaultSessionId,
      approvalProfileId: context.approvalProfileId ?? null,
      approvalProfileTeamOrGroupDerived: context.approvalProfileTeamOrGroupDerived === true,
      ...(context.serverId ? { serverId: context.serverId } : {}),
      ...(context.authority ? { authority: context.authority } : {}),
      ...(context.actionCaller ? { actionCaller: context.actionCaller } : {}),
      ...(context.actionRequestAttributionV1 ? { actionRequestAttributionV1: context.actionRequestAttributionV1 } : {}),
      ...(context.runtimeAccountId ? { runtimeAccountId: context.runtimeAccountId } : {}),
      ...(context.runtimeRunId ? { runtimeRunId: context.runtimeRunId } : {}),
      ...(context.actionRequestId ? { actionRequestId: context.actionRequestId } : {}),
      ...(context.externalActionCredential ? { externalActionCredential: context.externalActionCredential } : {}),
      ...(context.externalActionExecutionAuthorization
        ? { externalActionExecutionAuthorization: context.externalActionExecutionAuthorization }
        : {}),
      ...(context.signExternalActionApprovalInput
        ? { signExternalActionApprovalInput: context.signExternalActionApprovalInput }
        : {}),
      ...(context.externalActionTarget ? { externalActionTarget: context.externalActionTarget } : {}),
      ...(context.defaultSessionMachineId ? { defaultSessionMachineId: context.defaultSessionMachineId } : {}),
      surface: 'agent',
      authority: context.authority ?? 'account_automation',
      sessionListAccess: 'current_session',
      placement: null,
      ...(context.callerPermissionMode ? { callerPermissionMode: context.callerPermissionMode } : {}),
      ...(context.causalPermissionAuthority
        ? { causalPermissionAuthority: context.causalPermissionAuthority }
        : {}),
    }, { protectedSettings }));
  }

  function readProjectLaunchContext(context?: ActionExecutorContext) {
    return readRunInvocation(context)?.projectLaunchContext ?? params.context.projectLaunchContext;
  }

  function canControlSideQuestion(
    run: ExecutionRunState,
    sessionId: string | null,
    caller: RpcActionExecutorContext | undefined,
  ): boolean {
    const askerAccountId = run.requesterWorkAttributionV1?.accountId;
    const attribution = projectRpcRequesterWorkAttribution(caller, params.context.serverId);
    const { rpcSessionAuthorization: ownerReceipt, ...callerWithoutReceipt } = caller ?? {};
    // Only the owner's own unsigned call can stand in for explicit requester attribution.
    const genericOwnerControl = ownerReceipt?.kind === 'session.write' && ownerReceipt.authority === 'sessionOwner'
      && ownerReceipt.sessionId === sessionId && params.context.sessionId === sessionId
      && caller?.surface === 'rpc' && caller.authority === 'present_user'
      && (!caller.actionCaller || caller.actionCaller.kind === 'host') && !caller.machineAdmission
      && !carriesNonLocalRequesterAuthority(callerWithoutReceipt);
    const callerAccountId = attribution?.accountId ?? (genericOwnerControl ? params.context.runtimeAccountId : undefined);
    return run.intent === 'side_question' && Boolean(askerAccountId) && callerAccountId === askerAccountId;
  }

  function readSessionObservationAccountId(sessionId: string, caller: RpcActionExecutorContext | undefined): string | undefined {
    const receipt = caller?.rpcSessionAuthorization;
    const sessionOwner = receipt?.kind === 'session.write' && receipt.authority === 'sessionOwner'
      && receipt.sessionId === sessionId;
    const { runtimeAccountId: _hostAccountId, ...callerIdentity } = caller ?? {};
    return readAdmittedActionRequesterAccountId(callerIdentity)
      ?? (sessionOwner ? params.context.runtimeAccountId ?? params.context.guestSessionRequesterAccountId : undefined);
  }

  function readRunObservationAccountId(
    sessionId: string | null,
    opts: Parameters<NonNullable<ActionExecutorDeps['executionRunGet']>>[2],
  ): string | undefined {
    if (sessionId === null) return opts?.requesterWorkAttributionV1?.accountId;
    const caller = opts?.runtimeAccountContext;
    // A bound Agent carries the turn's requester. The socket receipt names the Session's owner.
    return isBoundAgentRunCaller(sessionId, caller) ? caller?.actionRequestAttributionV1?.requester?.accountId
      : readSessionObservationAccountId(sessionId, caller);
  }

  async function readRunResult(runId: string, sessionId: string, requesterAccountId: string | undefined) {
    if (!requesterAccountId || requesterAccountId !== params.context.runtimeAccountId) return undefined;
    const record = await readRetainedExecutionRunRecord(runId);
    const result = projectRetainedExecutionRunResult(record, sessionId, requesterAccountId);
    return result && { ...result, resultHostMachineId: params.context.machineId };
  }

  /** A protected Session scopes Run access to the admitted requester. */
  function readProtectedObservationAccountId(
    sessionId: string | null,
    caller: RpcActionExecutorContext | undefined,
  ): string | null | undefined {
    if (sessionId !== null && hasProtectedObservationScope(params.context)) {
      return readSessionObservationAccountId(sessionId, caller) ?? null;
    }
    return undefined;
  }

  function readObservedRun(
    runId: string,
    sessionId: string | null,
    opts: Parameters<NonNullable<ActionExecutorDeps['executionRunGet']>>[2],
    refreshRetained = true,
    checkProof = false,
  ) {
    const protectedObservationAccountId = readProtectedObservationAccountId(sessionId, opts?.runtimeAccountContext);
    return params.manager.getForRequest(runId, sessionId, opts?.requesterWorkAttributionV1,
      { refreshRetained, protectedObservationAccountId,
        scopedWorkProof: checkProof ? readDetachedWorkProof(sessionId, opts?.runtimeAccountContext, runId) : undefined });
  }

  function isAuthoritativeScope(sessionId: string | null): boolean {
    return sessionId === params.context.sessionId;
  }

  function readDetachedRunRequester(
    authorization: ActionExecutorContext['externalActionExecutionAuthorization'],
    projectLaunchContext: ExecutionRunProjectLaunchContext | undefined,
  ) {
    if (authorization) {
      const requester = readRequesterAccountActionContext(authorization);
      return { credentials: requester?.credentials, readNativeOfferedModel: requester?.readNativeOfferedModel };
    }
    const bootstrap = projectLaunchContext?.requester?.bootstrap;
    const readNativeOfferedModel = params.context.readRequesterNativeOfferedModel;
    return { credentials: bootstrap?.credentials, readNativeOfferedModel: bootstrap && readNativeOfferedModel
      ? (request: Parameters<typeof readNativeOfferedModel>[1], signal?: AbortSignal) => readNativeOfferedModel(bootstrap, request, signal)
      : undefined };
  }

  async function startAdmittedRun(
    raw: unknown,
    sessionId: string | null,
    actionId: 'execution.run.start' | 'execution.run.ensure_or_start',
    actionOptions?: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2],
  ): Promise<ExecutionRunStartResult> {
    const classifyFailure = (
      failure: ExecutionRunRpcFailure,
      runCreation: 'noRunCreated' | 'outcomeUnknown',
      error?: unknown,
    ): ExecutionRunRpcFailure => carryActionFailureDiagnostic({
      ...failure,
      details: withExecutionRunStartFailureDetails(failure.details, runCreation,
        error === undefined ? undefined : readUnexpectedActionErrorDiagnosticV1(error).errorClass),
    }, error ?? failure);
    const beforeStart = (failure: ExecutionRunRpcFailure, error?: unknown) => classifyFailure(failure, 'noRunCreated', error);

    const parsed = ExecutionRunStartAdmissionRequestSchema.safeParse(raw);
    if (!parsed.success) return beforeStart(invalidParams());
    if (
      parsed.data.initialInput?.kind === 'deferred_session_pending'
      && (sessionId === null || actionOptions?.actionCaller?.kind !== 'workflowRun')
    ) {
      return beforeStart(invalidParams());
    }
    const requestedBackend = parsed.data.backendTarget ? resolveExecutionRunRuntimeBackendTarget(parsed.data.backendTarget) : null;
    const inheritsSessionAgent = sessionId !== null && parsed.data.intent === 'side_question' && !parsed.data.backendTarget;
    if (inheritsSessionAgent && (parsed.data.childSelection !== undefined || parsed.data.connectedServices !== undefined
      || parsed.data.connectedServicesDefaultServiceIds?.length)) return beforeStart(invalidParams());
    const task = readExecutionRunBackgroundTaskIdV1(parsed.data);
    const usesBackgroundTaskRunner = task !== undefined && task !== 'memory_hints';
    if (!requestedBackend && !usesBackgroundTaskRunner && !inheritsSessionAgent) return beforeStart(invalidParams());
    const backendId = requestedBackend ? resolveExecutionRunRuntimeBackendId(requestedBackend) : undefined;
    let normalizedReviewIntentInput: ReviewStartInput | undefined;
    if (parsed.data.intent === 'review') {
      if (!backendId) return beforeStart(invalidParams());
      const reviewInput = resolveReviewExecutionRunIntentInput(parsed.data.intentInput, {
        engineId: backendId,
        instructions: parsed.data.instructions ?? '',
      });
      if (reviewInput.kind === 'invalid') {
        return beforeStart({
          ok: false,
          error: 'Invalid review intentInput; omit it for a default prompt review or provide a valid review start or follow-up payload',
          errorCode: 'execution_run_invalid_action_input',
        });
      }
      if (reviewInput.kind === 'review_start') {
        normalizedReviewIntentInput = reviewInput.input;
      }
    }
    const intentPolicy = resolveExecutionRunIntentPolicy(parsed.data.intent);
    if (intentPolicy.requiredFeatureId) {
      const featureId = intentPolicy.requiredFeatureId;
      const serverSnapshot = params.context.getServerFeaturesSnapshot?.();
      const featureDecision = resolveCliFeatureDecision({ featureId, serverSnapshot });

      if (featureDecision.state !== 'enabled') {
        return beforeStart({
          ok: false,
          error: featureId === 'voice' || featureId.startsWith('voice.')
            ? 'Voice feature disabled'
            : 'Feature disabled',
          errorCode: 'execution_run_not_allowed',
          details: {
            featureId,
            blockedBy: featureDecision.blockedBy,
            blockerCode: featureDecision.blockerCode,
          },
        });
      }
    }
    const policyValidation = validateExecutionRunStartIntentPolicy({
      intent: parsed.data.intent,
      permissionMode: parsed.data.permissionMode,
      retentionPolicy: parsed.data.retentionPolicy,
      runClass: parsed.data.runClass,
      ioMode: parsed.data.ioMode,
    });
    if (!policyValidation.ok) {
      return beforeStart(policyValidation);
    }
    if (intentPolicy.startPreflight) {
      if (!backendId) return beforeStart(invalidParams());
      const preflight = await intentPolicy.startPreflight({
        backendId,
        intentInput: parsed.data.intentInput,
        cwd: params.context.cwd,
        env: sessionProcessEnvironment(),
      });
      if (!preflight.ok) {
        return beforeStart(preflight);
      }
    }
    if (!params.policy.allowIoModes.has(parsed.data.ioMode)) {
      return beforeStart({ ok: false, error: 'Unsupported ioMode', errorCode: 'execution_run_not_allowed' });
    }

    const parentRunId = readParentRef(raw, 'parentRunId');
    const parentCallId = readParentRef(raw, 'parentCallId');
    const invocation = readRunInvocation(actionOptions?.runtimeAccountContext);
    const restrictedStart = invocation?.admittedRestrictedStart;
    const projectLaunchContext = readProjectLaunchContext(actionOptions?.runtimeAccountContext);
    const projectSetupOperation = invocation?.projectSetupOperation ?? params.context.projectSetupOperation;

    try {
      const permissionRequestStore = readPermissionRequestStore(actionOptions?.permissionRequestStore);
      if (actionOptions?.permissionRequestStore !== undefined && !permissionRequestStore) {
        return beforeStart(invalidParams());
      }
      const workflowObservationSink = readExecutionRunWorkflowObservationSink(
        actionOptions?.workflowObservationSink,
      );
      if (actionOptions?.workflowObservationSink !== undefined && !workflowObservationSink) {
        return beforeStart(invalidParams());
      }
      if (workflowObservationSink && !parsed.data.localInputId) {
        return beforeStart(invalidParams());
      }
      // Qualify the admitted requester once, before any Session effect.
      const caller: (RpcActionExecutorContext & RunInvocationContext) | undefined = actionOptions?.runtimeAccountContext;
      const agentStart = actionOptions?.agentStartContext;
      const callingRunId = sessionId === null && caller?.authority === 'account_automation'
        ? caller.runtimeRunId
        : agentStart?.caller.kind === 'session' && agentStart.caller.sessionId === sessionId
          ? agentStart.attachedCallerRunId : undefined;
      const directLeadSessionCaller = !callingRunId && (isBoundAgentRunCaller(sessionId, caller)
        || agentStart?.caller.kind === 'session' && agentStart.caller.sessionId === sessionId);
      const requesterScope = actionOptions?.requesterWorkAttributionV1;
      const callingRun = callingRunId && (sessionId !== null || requesterScope)
        ? await params.manager.getForRequest(callingRunId, sessionId, requesterScope, { scopedWorkProof: undefined }) : null;
      const callingRunRequester = sessionId !== null || callingRun?.guestWorkKey
        ? readCallingRunRequester(callingRun, caller, params.context.runtimeAccountId) : undefined;
      const brokeredSessionRequester = invocation?.brokeredSessionRequesterAccountId;
      const sessionRunRequesterAccountId = restrictedStart?.accountId ?? brokeredSessionRequester
        ?? invocation?.admittedScopedReviewAccountId;
      const usesAttachedAgentDefault = !brokeredSessionRequester && !restrictedStart?.inheritsSessionAgent && sessionId !== null && !parsed.data.resumeHandle
        && (parsed.data.childSelection === 'agentDefault' || (invocation?.protectedSettings?.settingsWithheld === true
          && startsRunOnAgentDefaultAccountV1(EXECUTION_RUN_START_ACTION_ID_V1, parsed.data)));
      const admittedRequester = params.context.admittedReplayRequester ?? callingRunRequester;
      const authorizationRequester = usesAttachedAgentDefault ? admittedRequester : callingRunRequester;
      const attachedRequesterAuthorization = sessionId === null || invocation?.appliedSessionSelection ? undefined : params.context.attachedRequesterAuthorization
        ?? (authorizationRequester ? (authorizationRequester === callingRunRequester ? callingRunRequester?.executionAuthorization : undefined)
          : actionOptions?.externalActionExecutionAuthorization ?? (usesAttachedAgentDefault ? caller?.callerInputAuthorization : undefined));
      const starterAccountId = callingRunRequester ? callingRunRequester.personStarterAccountId : caller?.[personRunStarterAccountId];
      const claimedWorkflow = readClaimedWorkflowWorkProof(caller);
      const admittedWorkflowRun = caller && readActionWorkflowOriginRunIdV1(caller);
      const admittedDetachedWorkflowAgentRun = sessionId === null && parsed.data.intent === 'agent'
        && caller?.admittedWorkflowStepStart === EXECUTION_RUN_START_ACTION_ID_V1 ? admittedWorkflowRun : undefined;
      const openedRequester = readRequesterAccountActionTransportContext(attachedRequesterAuthorization);
      const qualification = sessionId === null || admittedRequester || sessionRunRequesterAccountId ? undefined
        : invocation?.requesterQualification
          ?? await qualifyAttachedRunRequester(params.context, sessionId, caller, attachedRequesterAuthorization);
      if (qualification && 'ok' in qualification) return beforeStart(qualification);
      const nativeRequester = admittedRequester ? admittedRequester.nativeRequester : qualification?.nativeRequester;
      let backendTarget = requestedBackend;
      let appliedSessionSelection = invocation?.appliedSessionSelection;
      if (inheritsSessionAgent) {
        const applied = await params.manager.readAppliedRunSelection?.(sessionId, actionOptions?.signal);
        backendTarget = applied?.status === 'applied' ? resolveExecutionRunRuntimeBackendTarget(applied.backendTarget) : null;
        if (applied?.status !== 'applied' || !backendTarget) {
          return beforeStart({ ok: false, errorCode: 'execution_run_parent_selection_unavailable',
            error: 'The Session Agent is unavailable for side questions.',
            ...(applied?.status === 'unavailable' && applied.failureCause ? { failureCause: applied.failureCause } : {}),
          });
        }
        appliedSessionSelection = applied;
      }
      // A detached Run belongs to the admitted requester it runs for, including a local child's
      // carried Action. The same choice selects its Account settings and defaults.
      const runAuthorization = readRunRequesterAuthorization({
        callerInputAuthorization: caller?.callerInputAuthorization,
        localActionContext: { externalActionExecutionAuthorization: actionOptions?.externalActionExecutionAuthorization },
      });
      const runRequester = readRequesterAccountActionContext(runAuthorization);
      const callerAuthorization = sessionId === null ? caller?.callerInputAuthorization
        : attachedRequesterAuthorization && isAdmittedReviewStartBindingV1(attachedRequesterAuthorization.binding)
          ? attachedRequesterAuthorization : undefined;
      const plainScopedReview = callerAuthorization && callerAuthorization.binding.accountEncryptionMode === 'plain'
        && isAdmittedReviewStartBindingV1(callerAuthorization.binding);
      const reviewKey = readRequesterReviewKey(callerAuthorization);
      // A Run in the guest's own Session has that Session's sign-in. A detached one needs what was brought along.
      const reviewAuthorization = parsed.data.intent === 'review'
        && (plainScopedReview || (sessionId === null ? reviewKey?.runSignIns : reviewKey)) ? callerAuthorization : undefined;
      const detachedRequesterAuthorization = runRequester?.authorization ?? reviewAuthorization;
      const requesterExecutionAuthorization = attachedRequesterAuthorization ?? reviewAuthorization;
      const requesterWorkAttributionV1 = admittedRequester ? admittedRequester.requesterWorkAttributionV1 : sessionId === null ? actionOptions?.requesterWorkAttributionV1
        ?? (detachedRequesterAuthorization ? projectRpcRequesterWorkAttribution({ callerInputAuthorization: detachedRequesterAuthorization },
          params.context.serverId) : undefined)
        : qualification?.carriedRequester
          ?? (!qualification?.hasAdmittedRequester && params.context.sessionId === sessionId
            ? await params.context.readRequesterWorkAttributionV1?.() : undefined)
          ?? actionOptions?.requesterWorkAttributionV1;
      const { replay } = parsed.data;
      if (replay?.kind === 'side_question.v1' && replay.sessionId) {
        // An attached question is about its own Session.
        if (sessionId !== null) return beforeStart(invalidParams());
        // The Session is read with the person's own sign-in, past the limits of an Agent, a Workflow or a token.
        if (!isSideQuestionAsker(requesterWorkAttributionV1?.accountId, caller && { ...caller, requesterWorkAttributionV1 }, 'execution.run.start')) {
          return beforeStart({ ok: false, errorCode: 'present_user_required', error: 'Only a person can ask about a Session outside it' });
        }
      }
      const runAdmission = sessionRunRequesterAccountId ? { admittedAccountId: sessionRunRequesterAccountId }
        : admittedRequester ? { admittedAccountId: admittedRequester.admittedAccountId,
          admittedWithoutAccount: admittedRequester.admittedWithoutAccount } : readRunAdmission(sessionId, caller,
          attachedRequesterAuthorization ?? actionOptions?.externalActionExecutionAuthorization);
      if (invocation?.admittedSessionRunWorkKey && caller?.admittedSessionRunStarter?.accountId !== runAdmission.admittedAccountId) {
        return beforeStart(refuseActionOnSessionWithoutRequesterSignInV1());
      }
      const scopedWorkIngress = readScopedWorkIngress(caller);
      const attachedWorkIngress = readRetainedVerifiedExternalActionRequester(attachedRequesterAuthorization) ?? scopedWorkIngress;
      const requesterAccountId = runAdmission.admittedAccountId ?? requesterWorkAttributionV1?.accountId;
      const attachedWorkKey = requesterAccountId && attachedWorkIngress?.authorization.binding.accountId === requesterAccountId
        ? attachedWorkIngress.guestWorkKey : undefined;
      const requestedBy = readRunRequestAttribution(params.context, sessionId, caller, runAdmission.admittedAccountId);
      const turnRequester = typeof requestedBy === 'object' ? requestedBy.requester : undefined;
      const hostHomeId = params.context.readHomeServerIdentityId?.() ?? params.context.serverId;
      const trackDelegate = parsed.data.intent === 'delegate' && sessionId !== null
        && caller?.workStartPreferencesV1?.saveAsTasks === 'always' && typeof requestedBy === 'object'
        && !!turnRequester && !requestedBy.fromAnotherPerson
        && turnRequester.accountId === params.context.runtimeAccountId && turnRequester.serverId === hostHomeId;
      const taskStartRequestId = trackDelegate && actionOptions?.actionRequestId
        ? JSON.stringify(['attached-delegate', sessionId, actionOptions.actionRequestId]) : undefined;
      const rawTaskId = trackDelegate ? readRecord(parsed.data.intentInput).taskId : undefined;
      const taskId = rawTaskId === undefined ? undefined : TaskResourceAddressV1Schema.shape.taskId.safeParse(rawTaskId);
      if (trackDelegate && (!taskStartRequestId || (caller?.surface !== 'agent' && caller?.surface !== 'mcp') || taskId?.success === false)) {
        return beforeStart(invalidParams());
      }
      const requesterBinding = openedRequester?.authorization.binding;
      const requesterUnidentified = typeof requestedBy === 'object' && requestedBy.fromAnotherPerson === true;
      const usesRequesterCustody = !restrictedStart && usesAttachedAgentDefault && (requesterBinding !== undefined
        || !!turnRequester && (turnRequester.accountId !== params.context.runtimeAccountId || turnRequester.serverId !== hostHomeId)
        || requesterUnidentified);
      const requesterDefaultUnavailable = usesRequesterCustody && (!requesterBinding
        || (requesterUnidentified && requesterBinding.accountId === params.context.runtimeAccountId)
        || (turnRequester && (turnRequester.accountId !== requesterBinding.accountId || turnRequester.serverId !== requesterBinding.serverIdentityId)));
      // Both an ordinary helper and an opened Crew row use the guest's choice for this Agent.
      const sessionAgent = agentStart?.baseline.configuration?.agentTarget
        ?? (appliedSessionSelection?.status === 'applied' ? appliedSessionSelection.backendTarget : undefined);
      const helperTarget = readBackendTargetKeyV2(parsed.data.runnerAgentTarget ?? backendTarget);
      const differentGuestHelper = restrictedStart ? !restrictedStart.inheritsSessionAgent
        : directLeadSessionCaller && sessionAgent !== undefined && helperTarget !== null
          && readBackendTargetKeyV2(sessionAgent) !== helperTarget;
      const guestHelperWithoutChoice = differentGuestHelper
        && (parsed.data.intent === 'delegate' || parsed.data.intent === 'agent')
        && parsed.data.modelId === undefined && parsed.data.modelSelection === undefined
        && parsed.data.teamCredentialModel === undefined && parsed.data.connectedServices === undefined
        && parsed.data.connectedServicesDefaultServiceIds === undefined;
      const protectedDefault = !restrictedStart?.inheritsSessionAgent && invocation?.protectedSettings?.settingsWithheld && !usesRequesterCustody
        && sessionId !== null && !parsed.data.resumeHandle
        && (guestHelperWithoutChoice || startsRunOnAgentDefaultAccountV1(EXECUTION_RUN_START_ACTION_ID_V1, parsed.data));
      const effectiveTarget = protectedDefault ? helperTarget : null;
      const lentDefault = effectiveTarget ? invocation?.protectedSettings?.defaultsByAgentTargetKey?.[effectiveTarget] : undefined;
      const protectedAgentId = effectiveTarget ? resolveExecutionRunRuntimeBackendId(effectiveTarget) : undefined;
      if (sessionId !== null && helperTarget && guestHelperWithoutChoice
        && (requesterDefaultUnavailable || protectedDefault && !lentDefault)) {
        // Only this Session's Agent can use its already applied route. Other requesters and
        // child Runs use the bridge's own parent and requester selection.
        const canUseSessionSelection = !requesterDefaultUnavailable && nativeRequester === undefined && !callingRun;
        const parent = canUseSessionSelection
          ? appliedSessionSelection ?? await params.manager.readAppliedRunSelection?.(sessionId, actionOptions?.signal)
          : undefined;
        if (parsed.data.childSelection === 'agentDefault' || !canInheritExecutionRunParentRouteAcrossAgents(parent)) {
          return beforeStart({ ok: false, errorCode: 'execution_run_child_choice_required',
            error: EXECUTION_RUN_INCOMPATIBLE_PARENT_CHOICE_MESSAGE,
            details: { childChoice: projectExecutionRunChildChoiceV1({
              agentTargetKey: helperTarget,
              parentModelSelection: readExecutionRunParentChoiceModel(parent),
              parentRouteCompatibility: 'incompatible',
            }) },
          });
        }
        appliedSessionSelection = parent;
      } else if (requesterDefaultUnavailable
        || protectedAgentId && !lentDefault && resolveCatalogAgentConnectedAccountServiceIds(protectedAgentId).length > 0) {
        return beforeStart(runDefaultAccountNotLent(requesterDefaultUnavailable ? backendId : protectedAgentId));
      }
      let accountSettings: Record<string, unknown> | null;
      try {
        accountSettings = usesRequesterCustody
          ? await openedRequester?.readAccountSettings?.(actionOptions?.signal) ?? null
          : invocation?.protectedSettings ?? (brokeredSessionRequester ? null : await params.context.resolveAccountSettings?.() ?? null);
      } catch (error) {
        return beforeStart(executionRunSetupFailure(error), error);
      }
      const reviewPromptBehavior = readRequesterReviewCodingPromptBehavior(reviewAuthorization);
      if (sessionId === null && requesterAccountId !== undefined && requesterAccountId !== params.context.runtimeAccountId) {
        const ingress = projectLaunchContext?.ingress;
        const workflow = readClaimedWorkflowBootstrap(ingress, admittedWorkflowRun) ?? ingress?.requesterSessionBootstrap;
        const held = workflow?.credentials.heldWorkflowRun;
        const pressed = workflow?.credentials.pressedWorkflowRun;
        const workflowPromptBehavior = held && held.runId === admittedWorkflowRun
          ? held.birth.codingPromptBehaviorV1
          : pressed && pressed.runId === admittedWorkflowRun ? pressed.signIns?.codingPromptBehaviorV1 : undefined;
        const runSignIns = runAuthorization?.binding.accountId === requesterAccountId
          ? runRequester?.runSignIns ?? readScopedRunSignIns(runAuthorization) : undefined;
        const requesterPromptBehavior = admittedWorkflowRun ? workflowPromptBehavior : reviewPromptBehavior ?? runSignIns?.codingPromptBehaviorV1;
        if (accountSettings || requesterPromptBehavior) {
          accountSettings = { ...accountSettings, codingPromptBehaviorV1: requesterPromptBehavior ?? DEFAULT_CODING_PROMPT_BEHAVIOR_V1 };
        }
      } else if (reviewPromptBehavior) {
        accountSettings = { ...accountSettings, codingPromptBehaviorV1: reviewPromptBehavior };
      }
      if (parsed.data.teamCredentialSessionBindingConsent?.sessionId !== undefined
          && parsed.data.teamCredentialSessionBindingConsent.sessionId !== sessionId) {
        return beforeStart(invalidParams());
      }
      // The Run's Team selection is its own binding (`PLAN.md` §2.3): it travels
      // with the Run to its broker open and is never committed to the parent
      // Session. Only a Team-visibility requirement the user confirmed touches
      // the parent, and only its access, through the Session access owner.
      const consent = parsed.data.teamCredentialSessionBindingConsent;
      if (sessionId !== null && parsed.data.teamCredentialModel && consent) {
        const grantVisibility = params.context.grantAttachedRunTeamVisibility;
        if (!grantVisibility) {
          return beforeStart({
            ok: false,
            error: 'Session access owner is unavailable',
            errorCode: 'execution_run_team_session_binding_unavailable',
          });
        }
        let granted: Awaited<ReturnType<GrantAttachedRunTeamVisibility>>;
        try {
          granted = await grantVisibility({
            sessionId, teamId: consent.teamId,
            ...(actionOptions?.signal ? { signal: actionOptions.signal } : {}),
            requiredTeamCredential: {
              resourceId: parsed.data.teamCredentialModel.resourceId,
              expectedResourceRevision: parsed.data.teamCredentialModel.expectedResourceRevision,
              deliveryMode: parsed.data.teamCredentialModel.deliveryMode,
            },
          });
        } catch (error) {
          return beforeStart({
            ok: false,
            error: error instanceof Error ? error.message : 'Team visibility grant failed',
            errorCode: 'execution_run_team_session_binding_rejected',
          }, error);
        }
        if (!granted.ok) {
          const cause = granted.failureCause;
          const refusal = readTeamCredentialRefusal({
            code: granted.errorCode,
            reason: cause && 'nativeErrorReason' in cause ? cause.nativeErrorReason : undefined,
          });
          return beforeStart(refusal ? carryActionFailureDiagnostic({
            ...granted, details: { ...readRecord(granted.details), reason: refusal.reason },
          }, granted) : granted);
        }
      }
      const {
        teamCredentialSessionBindingConsent: _teamCredentialSessionBindingConsent,
        // Nonsecret custody facts are still host-only. A passthrough public
        // request must not acquire identity merely by naming the internal field.
        actionRequestId: _callerActionRequestId,
        actionRequestAttributionV1: _callerActionRequestAttribution,
        fanoutIndex,
        sharedWorkspacePlacement,
        workspace: _callerWorkspace,
        prepareSharedWorkspace: _callerPrepareSharedWorkspace,
        requesterWorkAttributionV1: _callerAttribution,
        requesterExecutionAuthorization: _callerRequesterExecutionAuthorization,
        requesterReviewPorts: _callerRequesterReviewPorts,
        installedReviewCustody: _callerInstalledReviewCustody,
        attachedReviewUsesRunSignIns: _callerAttachedReviewUsesRunSignIns,
        nativeRequester: _callerNativeRequester,
        projectLaunchContext: _callerProjectLaunchContext,
        admittedWithoutAccount: _callerAdmittedWithoutAccount,
        projectSetupOperation: _callerProjectSetupOperation,
        runReportPolicy: _callerRunReportPolicy,
        personStarterAccountId: _callerPersonStarterAccountId,
        ownWorkflowStep: _callerOwnWorkflowStep,
        admittedAccountId: _callerAdmittedAccountId,
        reviewVerification: _callerReviewVerification,
        startedCrewRow: _callerStartedCrewRow,
        tellLeadWhenQuietAfterMs,
        actionInvocation: _callerActionInvocation,
        approvalProfileTeamOrGroupDerived: _callerApprovalProfileTeamOrGroupDerived,
        workflowOwnsRunFailure,
        nativeSandbox,
        codingPromptBehaviorOverrides,
        launchProfileRevision,
        ...runStartRequest
      } = parsed.data;
      const requester = sessionId === null
        ? readDetachedRunRequester(actionOptions?.externalActionExecutionAuthorization, projectLaunchContext) : undefined;
      const workflowRoleReferences = sessionId === null && admittedWorkflowRun ? caller?.workflowRoleReferences : undefined;
      // Work with captured requester custody reads through that Account.
      let promptCredentials = sessionRunRequesterAccountId ? undefined : requesterExecutionAuthorization
        ? openedRequester?.credentials
        : sessionId === null && actionOptions?.externalActionExecutionAuthorization
          ? requester?.credentials
          : requester?.credentials ?? await params.context.readPromptCredentials?.() ?? undefined;
      if (promptCredentials && !promptCredentials.requesterSessionCredentialScope) {
        // Ordinary Session credentials also need their captured Home. Missing
        // custody stays unavailable; memory preparation must not select ambient state.
        const credentialsServerId = usesRequesterCustody ? requesterBinding?.serverIdentityId : params.context.serverId;
        const credentialsServerUrl = usesRequesterCustody ? openedRequester?.serverHttpBaseUrl : params.context.serverUrl;
        promptCredentials = credentialsServerId && credentialsServerUrl
          ? bindRequesterSessionCredentialScope({ ...promptCredentials }, {
            serverId: credentialsServerId,
            serverHttpBaseUrl: normalizeServerHttpBaseUrl(credentialsServerUrl),
          })
          : undefined;
      }
      // Decide once whether this Review Run may spend the installed Account's
      // Review ports; materialization and settlement consume the stamp.
      const reviewRound = isRecord(parsed.data.intentInput) ? parsed.data.intentInput.reviewRound : undefined;
      const reviewBound = parsed.data.intent === 'review' || reviewRound !== undefined;
      const reviewCaller = actionOptions?.runtimeAccountContext
        ?? { ...actionOptions, serverId: actionOptions?.serverId ?? params.context.serverId };
      const reviewAccountId = params.context.runtimeAccountId ?? null;
      const installedReviewCustodyRefused = reviewBound && (plainScopedReview || callingRunRequester !== undefined
        || !await canUseLocalRuntimeReviewAccount(reviewCaller, reviewAccountId, params.context.serverId)
        && !await canSaveOwnTokenReview(reviewCaller, reviewAccountId, params.context.serverId,
          isRecord(reviewRound) ? reviewRound : undefined));
      const requesterReviewPorts = reviewAuthorization ? bindAdmittedReviewRunPorts(reviewAuthorization)
        : invocation?.heldReviewRunKey ? bindRequesterReviewRunPorts({ held: invocation.heldReviewRunKey }) : undefined;
      // A round of a guest's Review comes with what its first start was admitted for.
      if (params.context.guestSessionRequesterAccountId && parsed.data.intent === 'review' && reviewRound !== undefined && !requesterReviewPorts) {
        return beforeStart({ ok: false, errorCode: 'review_record_unavailable', error: 'Review records are unavailable' });
      }
      // Somebody the Session is shared with, whom the Home can't name now, must not start as its owner.
      const contributorReceipt = readRunSessionWriteReceipt(sessionId, caller?.rpcSessionAuthorization);
      if (requestedBy === 'not_named' && contributorReceipt && contributorReceipt.authority !== 'sessionOwner') {
        return beforeStart(executionRunScopeMismatch());
      }
      // The admitted Session owner remains the requester when the Run wakes their Agent.
      // Keep that attribution alongside the start's existing launch authority.
      const personStarter = caller?.[personRunStarterAccountId];
      const starterAccount = requestedBy === 'account_owner' ? params.context.runtimeAccountId
        : hasProtectedObservationScope(params.context) ? personStarter : undefined;
      const homeIdentity = starterAccount ? params.context.readHomeServerIdentityId?.() : undefined;
      const actionRequestAttributionV1 = restrictedStart && typeof requestedBy === 'object' ? requestedBy
        : sessionId && starterAccount && homeIdentity ? {
        requestRef: caller?.actionRequestId ?? randomUUID(),
        requester: { serverId: homeIdentity, accountId: starterAccount },
        persona: { serverId: homeIdentity, sessionId }, origin: null,
      } : undefined;
      const originalStartCaller = usesBackgroundTaskRunner ? actionOptions : caller?.admittedWorkflowStepStart ? caller : undefined;
      const leadMetadata = taskStartRequestId ? params.context.getSessionMetadata?.() : undefined;
      const saveAndTakeTask = taskStartRequestId && sessionId && typeof requestedBy === 'object' && turnRequester
        && (caller?.surface === 'agent' || caller?.surface === 'mcp')
        ? (runId: string) => saveAndTakeDelegatedRunTask({
            resolveExecutor: params.context.resolveOwnAccountActionExecutor,
            context: {
              surface: caller.surface,
              authority: caller.authority,
              actionCaller: caller.actionCaller ?? (agentStart?.caller.kind === 'session' ? agentStart.caller : undefined),
              actionRequestAttributionV1: requestedBy,
              approvalProfileId: actionOptions?.approvalProfileId,
              approvalProfileTeamOrGroupDerived: actionOptions?.approvalProfileTeamOrGroupDerived,
              ...(actionOptions?.causalPermissionAuthority ? { causalPermissionAuthority: actionOptions.causalPermissionAuthority } : {}),
              defaultSessionId: sessionId,
              runtimeAccountId: turnRequester.accountId,
              serverId: params.context.serverId,
              serverIdentityId: turnRequester.serverId,
              signal: actionOptions?.signal,
            },
            runId, sessionId,
            taskId: taskId?.data,
            title: runStartRequest.display?.title,
            leadSessionTitle: projectSessionSummaryV1(leadMetadata?.summary, leadMetadata?.name)?.text,
            instructions: runStartRequest.instructions,
          }) : undefined;
      const startCaller = saveAndTakeTask ? { ...originalStartCaller, saveAndTakeTask } : originalStartCaller;
      const crewRow = actionOptions?.startedCrewRow;
      const crewPresetId = parsed.data.launchProfileId;
      const admittedPreset = caller?.admittedWorkflowRunLaunchPreset;
      const heldWorkflowPreset = sessionId && admittedPreset?.id === parsed.data.launchProfileId ? admittedPreset : undefined;
      const crewStarts = sessionId && crewRow && crewPresetId
        ? await params.context.readRetainedCrewRunStarts?.(caller?.signal) : undefined;
      const crewStart = crewRow && crewPresetId
        ? readRetainedCrewRunSetupV1(crewStarts ?? undefined, crewRow.rowId, crewPresetId) : undefined;
      if (crewStart && 'ok' in crewStart) return beforeStart(crewStart);
      if (crewStarts !== undefined && !crewStart) {
        return beforeStart({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
          details: { reason: 'profile_unavailable', profileId: crewPresetId } });
      }
      const detachedStartEnvironments = (runRequester?.runSignIns ?? readScopedRunSignIns(reviewAuthorization ?? runAuthorization))?.startEnvironments;
      const hasStartEnvironmentReceipt = invocation?.heldStartEnvironment?.receipt !== undefined
        || (Array.isArray(detachedStartEnvironments) && detachedStartEnvironments.some(environment => environment.receipt !== undefined));
      const workflowStep = actionOptions?.actionCaller?.kind === 'workflowRun';
      // A detached initial Review uses the signed request's Review ID as its Run start key.
      const reviewStartBinding = (actionOptions?.externalActionExecutionAuthorization ?? callerAuthorization)?.binding;
      const admittedReviewReplay = sessionId === null && parsed.data.intent === 'review' && isRecord(reviewRound)
        && reviewRound.roundOrdinal === 1 && typeof reviewRound.reviewId === 'string'
        && actionOptions?.actionRequestId === reviewRound.reviewId
        && (reviewStartBinding?.actionId === REVIEW_START_ACTION_ID_V1
          && deriveAdmittedDetachedReviewIdV1(reviewStartBinding) === reviewRound.reviewId
          || isSealedLimitedTokenReviewIdV1(reviewRound.reviewId));
      const restrictedAttachedReview = sessionId !== null && reviewAuthorization?.binding.restrictedTarget === true;
      // The host that admitted the caller names the starter; this host's own reading comes second.
      const starterOrigin = [caller?.executionRunLaunchOrigin, actionOptions?.executionRunLaunchOrigin].find(origin =>
        origin !== undefined && origin.kind !== 'discussion' && origin.startedBy !== undefined
        && (sessionId === null || origin.kind === 'session' && origin.sessionId === sessionId));
      const launchOrigin = starterOrigin ?? (parsed.data.intent === 'side_question' && sessionId
        ? { kind: 'session' as const, sessionId } : undefined);
      const workspaceHost = params.context;
      const serverId = workspaceHost.readHomeServerIdentityId?.() ?? workspaceHost.serverId;
      const machineId = workspaceHost.machineId;
      if (sharedWorkspacePlacement && (
        parsed.data.intent !== 'delegate' || sessionId === null || sessionId !== workspaceHost.sessionId
        || !serverId || !machineId || nativeRequester === null
        || !requesterWorkAttributionV1 || requesterWorkAttributionV1.accountId !== workspaceHost.runtimeAccountId
        || requesterWorkAttributionV1.machineId !== machineId
      )) {
        return beforeStart({ ok: false, errorCode: 'target_unavailable', error: 'Shared worktree unavailable' });
      }
      const prepareSharedWorkspace = sharedWorkspacePlacement && serverId && machineId && sessionId
        ? async (runId: string, prepareWorkspaceTarget?: import('@/agent/runtime/bridges/executionRun/executionRunTypes').PrepareExecutionRunWorkspaceTarget) => {
            const unavailable = () => createRpcCallError({ error: 'Shared worktree unavailable', errorCode: 'target_unavailable' });
            if (sharedWorkspacePlacement.kind === 'reuse_shared_worktree') {
              const producer = await params.manager.getForRequest(
                sharedWorkspacePlacement.producerRunId, sessionId, requesterWorkAttributionV1,
                { scopedWorkProof: undefined, protectedObservationAccountId: requesterWorkAttributionV1?.accountId },
              );
              const workspace = producer?.launch?.workspace;
              const cwd = producer?.launch?.cwd;
              if (!cwd || !workspace || !('machineId' in workspace)
                || workspace.serverId !== serverId || workspace.machineId !== machineId) throw unavailable();
              // The admitted launch supplies the path. The selected native Agent opens it.
              return { cwd, workspace };
            }
            if (!prepareWorkspaceTarget) throw unavailable();
            const folder = await prepareWorkspaceTarget({
              sessionCreationTag: deriveSessionCreationTagV1({
                callerCreationNamespace: JSON.stringify(['shared-run-checkout', serverId, machineId, sessionId]),
                creationKey: runId,
              }),
              displayName: sharedWorkspacePlacement.displayName,
              baseRef: sharedWorkspacePlacement.baseRef,
            }, actionOptions?.signal);
            if (!folder.ok) {
              if (folder.result.type !== 'error') throw unavailable();
              const detail = folder.result.errorDetail;
              const code = detail?.kind === 'launch_error' ? detail.code : folder.result.errorCode;
              throw createRpcCallError({ error: folder.result.errorMessage, errorCode: code, failureCause: folder.failureCause });
            }
            if (!folder.checkoutRoot) throw unavailable();
            const { workspaceRef } = materializeWorkspaceRefForMachineRoot([], {
              serverId, machineId, rootPath: folder.checkoutRoot, nowMs: Date.now(), createId: randomUUID,
            });
            return { cwd: folder.directory, workspace: workspaceAddressFromRefV2(workspaceRef) };
          }
        : undefined;
      const requestId = actionOptions?.actionRequestId;
      const admittedRunRequestId = workflowStep || prepareSharedWorkspace || hasStartEnvironmentReceipt
        || invocation?.admittedGuestStart || admittedReviewReplay || restrictedAttachedReview
        ? requestId
        : requestId && runStartRequest.poolWorkerStart?.startOrigin === 'automatic'
          ? JSON.stringify(['pool-worker-start', hostHomeId, runAdmission.admittedAccountId, sessionId, callingRunId, requestId])
          : undefined;
      const admittedPresetRevision = actionId === EXECUTION_RUN_START_ACTION_ID_V1 && runStartRequest.launchProfileId && actionOptions
        ? LaunchProfileRevisionV1Schema.safeParse(launchProfileRevision).data : undefined;
      const inputActor = sessionId === null ? readDetachedRunInputActor(caller, actionId, params.context.runtimeAccountId, requestedBy) : undefined;
      const started = await params.manager.start({
        ...runStartRequest,
        ...(inputActor ? { inputActor } : {}),
        ...(admittedPresetRevision ? { launchProfileRevision: admittedPresetRevision } : {}),
        ...(restrictedStart?.inheritsSessionAgent && runStartRequest.childSelection === 'agentDefault' ? { childSelection: undefined } : {}),
        ...(lentDefault && backendTarget ? {
          childSelection: undefined,
          modelSelection: resolveExecutionRunAgentDefaultSelection({ backendTarget: parsed.data.runnerAgentTarget ?? backendTarget, accountSettings }),
          connectedServices: lentDefault,
        } : {}),
        ...(prepareSharedWorkspace ? { prepareSharedWorkspace } : {}),
        ...(requesterReviewPorts ? { requesterReviewPorts } : {}),
        requestedBy,
        ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
        ...(isOwnWorkflowStepV1(actionOptions?.actionCaller) ? { ownWorkflowStep: true as const } : {}),
        ...(starterAccountId ? { personStarterAccountId: starterAccountId } : {}),
        ...(actionOptions?.startedCrewRow ? { startedCrewRow: actionOptions.startedCrewRow } : {}),
        ...(installedReviewCustodyRefused ? { installedReviewCustody: 'refused' as const } : {}),
        ...(sessionId !== null && reviewAuthorization ? { attachedReviewUsesRunSignIns: restrictedAttachedReview } : {}),
        ...(caller?.reviewVerification ? { reviewVerification: caller.reviewVerification } : {}),
        ...(sessionId === null && nativeSandbox !== undefined ? { nativeSandbox } : {}),
        ...(parsed.data.intent === 'voice_agent' ? {
          actionInvocation: readAdmittedVoiceRunActionInvocation(actionOptions, actionId),
        } : {}),
        approvalProfileId: runStartRequest.approvalProfileId === undefined && sessionId !== null
          ? actionOptions?.approvalProfileId : runStartRequest.approvalProfileId,
        approvalProfileTeamOrGroupDerived: actionOptions?.approvalProfileTeamOrGroupDerived === true,
        signal: parsed.data.intent === 'voice_agent' || usesBackgroundTaskRunner || params.context.attachedRequesterAuthorization
          ? actionOptions?.signal : undefined,
        ...(projectLaunchContext ? { projectLaunchContext } : {}),
        ...(projectSetupOperation ? { projectSetupOperation } : {}),
        accountSettings,
        ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}),
        ...runAdmission,
        ...(nativeRequester !== undefined ? { nativeRequester } : {}),
        // The accepted Action context supplies role content and write policy;
        // the public request carries identity only.
        resolvedRole: parsed.data.roleId
          ? actionOptions?.startedCrewRole ?? actionOptions?.agentStartContext?.roles[parsed.data.roleId]
          : undefined,
        workflowRolePrompt: workflowRoleReferences ? {
          references: workflowRoleReferences,
          // A Workflow's Role documents require the Run requester's own custody.
          credentials: requester?.credentials ? promptCredentials : undefined,
        } : undefined,
        promptCredentials,
        admittedRunPromptBehaviorOverrides: admittedWorkflowRun || normalizedReviewIntentInput
          ? codingPromptBehaviorOverrides : undefined,
        ...(requesterExecutionAuthorization ? { requesterExecutionAuthorization } : {}),
        ...(launchOrigin ? { launchOrigin } : {}),
        // Detached admission uses the accepted requester's private catalog owner.
        // Attached Runs acquire their reader from the retained Session snapshot.
        readNativeOfferedModel: requester?.readNativeOfferedModel,
        workspaceWrites: resolveWorkspaceWritesV1(
          restrictedStart?.agentStartAdmission.workspaceWrites, parsed.data.workspaceWrites, actionOptions?.workspaceWrites,
        ),
        workflowTriggerAsk: actionOptions?.workflowTriggerAsk ?? caller?.workflowTriggerAsk,
        workDepth: restrictedStart?.agentStartAdmission.workDepth ?? actionOptions?.workDepth ?? 0,
        // The outer Action/RPC scope is authoritative; a passthrough field in
        // the nested start request must not select a second scope.
        sessionId,
        backendTarget: backendTarget ?? undefined,
        ...(normalizedReviewIntentInput ? {
          intentInput: normalizedReviewIntentInput,
          instructions: runStartRequest.instructions?.trim() ? runStartRequest.instructions : normalizedReviewIntentInput.instructions,
        } : {}),
        ...readRunRequestAuthority(requestedBy, caller, actionOptions?.causalPermissionAuthority),
        ...(admittedRunRequestId
          ? { actionRequestId: admittedRunRequestId,
              ...((workflowStep || prepareSharedWorkspace) && typeof fanoutIndex === 'number' ? { fanoutIndex } : {}) }
          : {}),
        ...(taskStartRequestId ? { actionRequestId: taskStartRequestId } : {}),
        ...(permissionRequestStore
          ? { getPermissionRequestStore: () => permissionRequestStore }
          : {}),
        ...(workflowObservationSink ? { workflowObservationSink } : {}),
        // Explicitly replace any passthrough request field with host-only proof.
        guestWorkKey: sessionId === null
          ? claimedWorkflow ? claimedWorkflow.key : admittedRequester?.guestWorkKey ?? scopedWorkIngress?.guestWorkKey
          : admittedRequester?.guestWorkKey ?? invocation?.admittedSessionRunWorkKey ?? attachedWorkKey,
        workerUpdateParentRunId: sessionId !== null ? callingRunId : undefined,
        workflowRunId: (claimedWorkflow ? caller?.executionRunWorkflowRunId : undefined) ?? actionOptions?.workflowRunId,
        ...(admittedDetachedWorkflowAgentRun ? {
          ...(workflowOwnsRunFailure ? { workflowRunId: admittedDetachedWorkflowAgentRun, workflowOwnsRunFailure } : {}),
          ...(tellLeadWhenQuietAfterMs !== undefined ? { tellLeadWhenQuietAfterMs } : {}),
        } : {}),
        workflowScope: actionOptions?.workflowScope,
        workflowOriginSessionId: readAdmittedWorkflowOriginSessionId(sessionId, actionOptions),
        ...(() => {
          const boundedTimeoutMs = resolveExecutionRunStartBoundedTimeoutMs({
            policy: params.policy,
            intent: parsed.data.intent,
          });
          return typeof boundedTimeoutMs === 'number' ? { boundedTimeoutMs } : {};
        })(),
        ...(parentRunId ? { parentRunId } : {}),
        ...(parentCallId ? { parentCallId } : {}),
      }, crewStart || heldWorkflowPreset || invocation?.heldStartEnvironment || appliedSessionSelection || directLeadSessionCaller || callingRun
        || admittedDetachedWorkflowAgentRun && caller?.workflowUsageLimitRecoveryPreference !== undefined
        ? { ...startCaller, heldCrewStart: crewStart, heldStartEnvironment: invocation?.heldStartEnvironment, heldWorkflowPreset,
            appliedSessionSelection, ...(callingRun ? { parentUsageLimitRecoveryPreference: callingRun.launch?.usageLimitRecoveryPreference ?? null }
              : admittedDetachedWorkflowAgentRun && caller?.workflowUsageLimitRecoveryPreference !== undefined
                ? { parentUsageLimitRecoveryPreference: caller.workflowUsageLimitRecoveryPreference }
                : directLeadSessionCaller ? { directLeadSessionCaller: true } : {}) }
        : startCaller);
      return { ok: true, ...started };
    } catch (error) {
      const actionRefusal = parseActionExecuteFailure(error);
      if (usesBackgroundTaskRunner && actionRefusal) return beforeStart(actionRefusal, error);
      const errorDetails = error && typeof error === 'object'
        ? (error as { details?: unknown }).details
        : undefined;
      const rawDetails = withExecutionRunStartFailureDetails(errorDetails,
        readExecutionRunStartRunCreation(errorDetails), readUnexpectedActionErrorDiagnosticV1(error).errorClass);
      const runCreation = readExecutionRunStartRunCreation(rawDetails);
      if (error instanceof PromptStackPreparationError) {
        return classifyFailure({ ok: false, errorCode: error.code,
          error: error.code === 'preparation_pending'
            ? 'The prompt library is temporarily unavailable.'
            : 'A required prompt document is missing or cannot be read with your sign-in.',
          details: { ...rawDetails, reason: error.reason } }, runCreation, error);
      }
      const roleRefusal = projectAccountRoleActionRefusalV1(error);
      if (roleRefusal) return classifyFailure({ ...roleRefusal, details: rawDetails }, runCreation, error);
      if (actionRefusal) {
        return classifyFailure({ ...actionRefusal, details: { ...readRecord(actionRefusal.details), ...rawDetails } }, runCreation, error);
      }
      const teamRefusal = readTeamCredentialRefusal(error);
      if (teamRefusal) {
        return classifyFailure({ ok: false, errorCode: teamRefusal.code, error: readExecutionRunErrorMessage(error),
          details: { ...rawDetails, reason: teamRefusal.reason } }, runCreation, error);
      }
      const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
      if (typeof code === 'string' && (AGENT_START_REFUSAL_CODES_V1 as readonly string[]).includes(code)) {
        return classifyFailure({ ok: false, errorCode: code, error: code,
          ...(rawDetails !== undefined ? { details: rawDetails } : {}) }, runCreation, error);
      }

      if (code === 'execution_run_not_allowed') {
        return classifyFailure({
          ok: false,
          error: error instanceof Error ? error.message : 'Execution run is not allowed in this scope',
          errorCode: 'execution_run_not_allowed',
          ...(rawDetails !== undefined ? { details: rawDetails } : {}),
        }, runCreation, error);
      }
      const providerErrorCode = ProviderErrorCodeV1Schema.safeParse(code);
      if (providerErrorCode.success) {
        return classifyFailure({
          ...executionRunSetupFailure(error, 'Provider launch failed'),
          ...(rawDetails !== undefined ? { details: rawDetails } : {}),
        }, runCreation, error);
      }
      const runErrorCode = readExecutionRunErrorCode(error);
      if (error instanceof VoiceAgentError || runErrorCode === CONNECTED_SERVICE_BINDING_UNSUPPORTED) {
        return classifyFailure({
          ok: false,
          error: error instanceof VoiceAgentError ? error.message : readExecutionRunErrorMessage(error),
          errorCode: error instanceof VoiceAgentError ? error.code : CONNECTED_SERVICE_BINDING_UNSUPPORTED,
          ...(error instanceof VoiceAgentError
            ? { failureCause: projectActionFailureCauseV1(error, VOICE_RUNTIME_START_REFUSAL_PHASE) } : {}),
          ...(rawDetails !== undefined ? { details: rawDetails } : {}),
        }, runCreation, error);
      }
      const transportCode = ExecutionRunTransportErrorCodeSchema.safeParse(code);
      const scmErrorCode = ScmDiffSummaryErrorCodeSchema.safeParse(code);
      const refusalCode = scmErrorCode.success ? scmErrorCode.data
        : transportCode.success ? undefined : readRpcErrorCode(error);
      const failureCause = ActionFailureCauseV1Schema.safeParse(
        error && typeof error === 'object' ? (error as { failureCause?: unknown }).failureCause : undefined);
      if (refusalCode) {
        return classifyFailure({
          ok: false,
          // A Run's coded refusal says why, with secrets masked. Any other error sends only its code.
          error: error && typeof error === 'object' && 'executionRunErrorCode' in error ? readExecutionRunErrorMessage(error, refusalCode) : refusalCode,
          errorCode: refusalCode,
          ...(failureCause.success ? { failureCause: failureCause.data } : {}),
          ...(rawDetails !== undefined ? { details: rawDetails } : {}),
        }, runCreation, error);
      }
      return classifyFailure({
        ok: false,
        error: error instanceof Error ? error.message : 'Execution failed',
        errorCode: transportCode.success ? transportCode.data : 'execution_run_failed',
        ...(rawDetails !== undefined ? { details: rawDetails } : {}),
        ...(failureCause.success ? { failureCause: failureCause.data } : {}),
      }, runCreation, error);
    }
  }

  actionDeps = {
    // This executor is already running inside the exact V2-capable daemon
    // owner. Remote callers perform exact-machine capability preflight before
    // reaching it; local daemon composition must not recursively probe itself.
    executionRunCheckProtocolV2: async () => ({ ok: true }),
    executionRunStart: async (sessionId, request, actionOptions) => {
      const disabled = ensureEnabled();
      if (disabled) {
        return {
          ...disabled,
          details: withExecutionRunStartFailureDetails(disabled.details, 'noRunCreated'),
        };
      }
      if (!isAuthoritativeScope(sessionId)) {
        const mismatch = executionRunScopeMismatch();
        return {
          ...mismatch,
          details: withExecutionRunStartFailureDetails(mismatch.details, 'noRunCreated'),
        };
      }
      let startRequest = request;
      if (readRunInvocation(actionOptions?.runtimeAccountContext)?.appliedSessionSelection) {
        // The Action executor checked the inherited model against any API token limits.
        // Leave the actual selection to the Session's existing launch inheritance.
        const { modelId: _modelId, modelSelection: _modelSelection, teamCredentialModel: _teamCredentialModel,
          ...inheritedRequest } = request;
        startRequest = inheritedRequest;
      }
      const started = await startAdmittedRun(startRequest, sessionId, 'execution.run.start', actionOptions);
      if (started.ok && params.context.machineId) actionOptions?.onStartMachine?.(params.context.machineId);
      return started.ok
        ? {
            runId: started.runId,
            callId: started.callId,
            sidechainId: started.sidechainId,
            ...(started.createdByRequest ? { createdByRequest: started.createdByRequest } : {}),
            ...(started.startContentOmissions ? { startContentOmissions: started.startContentOmissions } : {}),
            ...(started.signIn ? { signIn: started.signIn } : {}),
            ...(started.workspace ? { workspace: started.workspace } : {}),
            ...(started.requestedConfiguration
              ? { requestedConfiguration: started.requestedConfiguration }
              : {}),
            ...(started.preparedInstructionsFor ? { preparedInstructionsFor: started.preparedInstructionsFor } : {}),
            ...(started.quietReport ? { quietReport: started.quietReport } : {}),
            ...(started.voiceImageDestination && started.actionInvocation?.authority === 'present_user'
              ? { voiceImageDestination: started.voiceImageDestination } : {}),
            ...(started.voiceReady && started.actionInvocation?.authority === 'present_user'
              ? { voiceReady: started.voiceReady } : {}),
            ...(started.actionInvocation ? { actionInvocation: started.actionInvocation } : {}),
          }
        : started;
    },
    executionRunList: async (sessionId, request, opts) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const listRequest = ExecutionRunListRequestSchema.parse(request);
      const caller = opts?.runtimeAccountContext;
      const protectedAccount = readProtectedObservationAccountId(sessionId, caller);
      const observation = readRunObservationAccountId(sessionId, opts);
      if (caller?.sessionAroundRunOptions) {
        const around = caller.sessionAroundRunOptions;
        const runId = caller.runtimeRunId;
        if (sessionId === null ? (!runId || caller.authority !== 'account_automation') : !isBoundAgentRunCaller(sessionId, caller)) {
          return executionRunNotFound();
        }
        const serverId = opts?.serverId ?? params.context.serverId;
        const mayUseLocalAccount = !caller.actionRequestAttributionV1?.fromAnotherPerson
          && !caller.actionRequestAttributionV1?.requester && !carriesNonLocalRequesterAuthority(caller);
        const requester = sessionId === null ? observation
          : observation ?? (caller.actionRequestAttributionV1?.fromAnotherPerson ? undefined
            : readSessionObservationAccountId(sessionId, caller)
              ?? (mayUseLocalAccount ? params.context.runtimeAccountId : undefined));
        if (!serverId || !requester || caller.actionRequestAttributionV1?.requester?.accountId
          && caller.actionRequestAttributionV1.requester.accountId !== requester) return executionRunNotFound();
        await params.manager.waitForRetainedRunRecovery();
        return params.manager.listPublicForRequest(listRequest, sessionId, opts?.requesterWorkAttributionV1,
          protectedAccount === undefined ? undefined : protectedAccount ?? observation ?? null,
          readDetachedWorkProof(sessionId, caller), requester,
          { options: around, callerRunId: runId, serverId }) ?? executionRunNotFound();
      }
      await params.manager.recoverRetainedRuns();
      const requester = observation;
      const list = params.manager.listPublicForRequest(listRequest, sessionId, opts?.requesterWorkAttributionV1,
        protectedAccount, readDetachedWorkProof(sessionId, caller), requester);
      if (!list) return executionRunNotFound();
      if (sessionId === null) return list;
      if (!requester || requester !== params.context.runtimeAccountId) return list;
      const runs = await Promise.all(list.runs.map(async run => ({
        ...run,
        ...await readRunResult(run.runId, sessionId, requester),
      })));
      return { ...list, runs };
    },
    executionRunGet: async (sessionId, request, opts) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const parsed = ExecutionRunGetRequestSchema.parse(request);
      const admittedRun = await readObservedRun(parsed.runId, sessionId, opts, true, true);
      if (!admittedRun) return executionRunNotFound();
      opts?.signal?.throwIfAborted();
      const observation = readExecutionRunWorkflowObservationSink(opts?.workflowObservationSink);
      if (parsed.waitForInputId && opts?.permissionRequestStore !== undefined) {
        const store = readPermissionRequestStore(opts.permissionRequestStore);
        if (!store || !opts.workflowRunId || !await params.manager.rebindWorkflowInputPermissionRequestStore(parsed.runId, {
          workflowRunId: opts.workflowRunId, localInputId: parsed.waitForInputId, store,
          canSend: observation?.canResumeInterruptedInput,
        })) return invalidParams();
      }
      if (parsed.waitForOutput) {
        const starter = opts?.runtimeAccountContext ? readAdmittedAgentStarterV1(opts.runtimeAccountContext) : undefined;
        const releaseWait = params.manager.observeRunWait?.(parsed.runId, starter);
        try {
          await params.manager.waitForOutput(parsed.runId, parsed.waitForOutput, opts?.signal);
        } finally {
          releaseWait?.();
        }
      }
      const observedInputTurn = parsed.waitForInputId
        ? await params.manager.waitForInputTurn(parsed.runId, parsed.waitForInputId, opts?.signal,
          opts?.permissionRequestStore === undefined ? undefined : observation?.onInputAttention)
        : null;
      if (observedInputTurn && 'unavailable' in observedInputTurn) {
        return { ok: false, errorCode: 'execution_run_input_result_unavailable',
          error: 'Could not check the result of this message. Try waiting for it again.' };
      }
      if (observedInputTurn && 'refusedCode' in observedInputTurn) {
        return { ok: false, errorCode: observedInputTurn.refusedCode, error: `The Run didn't take this message: ${observedInputTurn.refusedCode}` };
      }
      const run = parsed.waitForOutput || parsed.waitForInputId
        ? await readObservedRun(parsed.runId, sessionId, opts, false)
        : admittedRun;
      if (!run) return executionRunNotFound();
      const requesterAccountId = readRunObservationAccountId(sessionId, opts);
      const projected = await projectExecutionRunGetResponse(run, {
        ...parsed, includeStartEnvironmentReceipt: true, requesterAccountId, observedInputTurn,
      }, params.manager);
      const offers = sessionId === null && parsed.includeStructured === true && projected.run.attention
        ? params.manager.projectDetachedRunOffers(run, projected.run.attention) : {};
      const usageLimitRecoveryTarget = projected.run.usageLimitRecovery && requesterAccountId
        ? params.manager.readUsageLimitRecoveryTarget(run.runId, requesterAccountId) : undefined;
      const transcript = parsed.transcript
        ? await params.manager.readAdmittedDetachedTranscript(run, opts?.requesterWorkAttributionV1, parsed.transcript.beforeSeq)
          .catch((error: unknown) => {
            logger.warn('[ExecutionRun] Could not read detached transcript', { code: readExecutionRunErrorCode(error) ?? 'unknown' });
            return undefined;
          })
        : undefined;
      const result = sessionId === null ? undefined : await readRunResult(run.runId, sessionId, requesterAccountId);
      return {
        ...projected,
        ...(result ? { run: { ...projected.run, ...result } } : {}),
        ...offers,
        ...(transcript ? { transcript } : {}),
        ...(usageLimitRecoveryTarget ? { usageLimitRecoveryTarget } : {}),
        ...(observedInputTurn && parsed.includeLatestToolResult !== false
          ? { latestToolResult: observedInputTurn.turn.result?.value ?? null }
          : {}),
      };
    },
    detachedExecutionRunSend: async (sessionId, request, actionOptions) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const parsed = ExecutionRunSendRequestSchema.parse(request);
      const run = await params.manager.getForRequest(parsed.runId, sessionId, actionOptions?.requesterWorkAttributionV1, { refreshRetained: true, scopedWorkProof: undefined });
      if (!run) return executionRunNotFound();
      const projected = params.manager.projectPublicState(run);
      const lifecycle = projected.lifecycle?.state;
      const recoverable = lifecycle === 'recoverable_with_input';
      const alreadyWorking = isExecutionRunActive(projected);
      const sideQuestion = run.intent === 'side_question';
      if (sessionId !== null && sideQuestion && run.promoted !== true) return refuseExecutionRunSendV1('closed');
      if (recoverable && parsed.resume !== true) return refuseExecutionRunSendV1('finished');
      // Ordinary attached input uses Session Pending. Exact recovery takes
      // the same checkpoint lifecycle decision the host publishes to callers.
      if (sessionId !== null && !sideQuestion && !recoverable) {
        if (projected.status === 'running') return refuseExecutionRunSendV1(alreadyWorking ? 'working' : 'waiting');
        return refuseExecutionRunSendV1(lifecycle === 'recoverable' && isExecutionRunWaitingForReopen(run) ? 'waiting' : 'closed');
      }
      const refusal = admitExecutionRunCallerTurn(run, actionOptions?.authority, actionOptions?.runtimeAccountContext);
      if (refusal) return refusal;
      const permissionRequestStore = readPermissionRequestStore(actionOptions?.permissionRequestStore);
      if (actionOptions?.permissionRequestStore !== undefined && !permissionRequestStore) {
        return { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Invalid interaction target' };
      }
      const workflowObservationSink = readExecutionRunWorkflowObservationSink(
        actionOptions?.workflowObservationSink,
      );
      if (actionOptions?.workflowObservationSink !== undefined && !workflowObservationSink) {
        return { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Invalid Workflow observation target' };
      }
      if (workflowObservationSink && !parsed.localInputId) {
        return { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Workflow observation requires an exact local input id' };
      }
      const projectLaunchContext = readProjectLaunchContext(actionOptions?.runtimeAccountContext);
      const caller = actionOptions?.runtimeAccountContext;
      const requestedBy = readRunRequestAttribution(params.context, sessionId, caller,
        readRunAdmission(sessionId, caller, actionOptions?.externalActionExecutionAuthorization).admittedAccountId);
      // A Home-admitted turn must not inherit the last requester if Home identity is unavailable.
      if (requestedBy === 'not_named' && readRunSessionWriteReceipt(sessionId, caller?.rpcSessionAuthorization)) return executionRunScopeMismatch();
      const startEnvironment = readRunInvocation(actionOptions?.runtimeAccountContext)?.heldStartEnvironment;
      const inputActor = sessionId === null
        ? readDetachedRunInputActor(caller, EXECUTION_RUN_SEND_ACTION_ID_V1, params.context.runtimeAccountId, requestedBy)
        : undefined;
      const sent = await params.manager.send(parsed.runId, {
        ...(inputActor ? { inputActor } : {}),
        ...(startEnvironment ? { startEnvironment } : {}),
        admittedRun: run,
        message: parsed.message,
        resume: parsed.resume,
        delivery: parsed.delivery,
        requestedBy,
        ...(projectLaunchContext ? { projectLaunchContext } : {}),
        ...(parsed.localInputId ? { localInputId: parsed.localInputId } : {}),
        ...(actionOptions?.actionRequestId ? { actionRequestId: actionOptions.actionRequestId } : {}),
        ...(parsed.resultContract ? { resultContract: parsed.resultContract } : {}),
        ...(parsed.structuredInput ? { structuredInput: parsed.structuredInput } : {}),
        ...(actionOptions?.effectiveCallerPermissionMode === undefined || actionOptions.causalPermissionAuthority
          ? readRunRequestAuthority(requestedBy, actionOptions?.runtimeAccountContext, readRunTurnAuthority(actionOptions)) : {}),
        ...(actionOptions?.effectiveCallerPermissionMode !== undefined
          ? { effectiveCallerPermissionMode: actionOptions.effectiveCallerPermissionMode }
          : {}),
        ...(caller?.callerInputConstraints ? { senderLimits: caller.callerInputConstraints } : {}),
        ...(actionOptions?.signal ? { signal: actionOptions.signal } : {}),
        ...(permissionRequestStore ? { permissionRequestStore } : {}),
        ...(workflowObservationSink ? { workflowObservationSink } : {}),
      });
      if (!sent.ok) {
        return {
          ok: false,
          error: sent.error ?? 'Send failed',
          errorCode: sent.errorCode ?? 'execution_run_failed',
          ...(sent.details ? { details: sent.details } : {}),
          ...(sent.failureCause ? { failureCause: sent.failureCause } : {}),
        };
      }
      return { ok: true, runActivity: alreadyWorking ? 'already_working' : 'woken' };
    },
    executionRunEnsure: async (sessionId, request, actionOptions) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const parsed = ExecutionRunEnsureRequestSchema.parse(request);
      const admittedRun = await params.manager.getForRequest(parsed.runId, sessionId, actionOptions?.requesterWorkAttributionV1, { refreshRetained: true, scopedWorkProof: undefined });
      if (!admittedRun) return executionRunNotFound();
      const refusal = refuseExecutionRunOutsideCallerLimits(admittedRun, actionOptions?.runtimeAccountContext);
      if (refusal) return refusal;
      const projectLaunchContext = readProjectLaunchContext(actionOptions?.runtimeAccountContext);
      const startEnvironment = readRunInvocation(actionOptions?.runtimeAccountContext)?.heldStartEnvironment;
      const ensured = await params.manager.ensure(parsed.runId, {
        admittedRun,
        actionInvocation: readAdmittedVoiceRunActionInvocation(actionOptions, 'execution.run.ensure'),
        ...(actionOptions?.externalActionExecutionAuthorization
          ? { executionAuthorization: actionOptions.externalActionExecutionAuthorization } : {}),
        resume: parsed.resume,
        ...(startEnvironment ? { startEnvironment } : {}),
        ...(actionOptions?.signal ? { signal: actionOptions.signal } : {}),
        ...(projectLaunchContext ? { projectLaunchContext } : {}),
        ...(actionOptions?.causalPermissionAuthority
          ? { causalPermissionAuthority: actionOptions.causalPermissionAuthority }
          : {}),
      });
      if (!ensured.ok) {
        return {
          ok: false,
          error: ensured.error ?? 'Ensure failed',
          ...(ensured.errorCode ? { errorCode: ensured.errorCode } : {}),
          ...(ensured.details ? { details: ensured.details } : {}),
        };
      }
      return ensured;
    },
    executionRunEnsureOrStart: async (sessionId, request, actionOptions) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const admitted = ExecutionRunEnsureOrStartRequestSchema.safeParse(request);
      if (!admitted.success) return { ...invalidParams(), error: admitted.error.message,
        details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
      const parsed = admitted.data;
      const runId = typeof parsed.runId === 'string' ? parsed.runId.trim() : '';
      if (runId) {
        const admittedRun = await params.manager.getForRequest(runId, sessionId, actionOptions?.requesterWorkAttributionV1, { refreshRetained: true, scopedWorkProof: undefined });
        if (!admittedRun) return executionRunNotFound();
        const refusal = refuseExecutionRunOutsideCallerLimits(admittedRun, actionOptions?.runtimeAccountContext);
        if (refusal) return refusal;
        const projectLaunchContext = readProjectLaunchContext(actionOptions?.runtimeAccountContext);
        const ensured = await params.manager.ensure(runId, {
          admittedRun,
          actionInvocation: readAdmittedVoiceRunActionInvocation(actionOptions, 'execution.run.ensure_or_start'),
          ...(actionOptions?.externalActionExecutionAuthorization
            ? { executionAuthorization: actionOptions.externalActionExecutionAuthorization } : {}),
          resume: parsed.resume,
          ...(actionOptions?.signal ? { signal: actionOptions.signal } : {}),
          ...(projectLaunchContext ? { projectLaunchContext } : {}),
          ...(actionOptions?.causalPermissionAuthority
            ? { causalPermissionAuthority: actionOptions.causalPermissionAuthority }
            : {}),
        });
        if (!ensured.ok) {
          return {
            ok: false,
            error: ensured.error ?? 'Ensure failed',
            ...(ensured.errorCode ? { errorCode: ensured.errorCode } : {}),
            ...(ensured.details ? { details: ensured.details } : {}),
          };
        }
        return { ...ensured, runId, created: false };
      }

      const started = await startAdmittedRun(parsed.start, sessionId, 'execution.run.ensure_or_start', actionOptions);
      if (!started.ok) return started;
      const { voiceReady: _voiceReady, ...result } = started;
      return { ...result, created: true };
    },
    executionRunStreamStart: async (sessionId, request, actionOptions) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const parsed = ExecutionRunTurnStreamStartRequestSchema.parse(request);
      const run = await params.manager.getForRequest(parsed.runId, sessionId, actionOptions?.requesterWorkAttributionV1, { refreshRetained: true, scopedWorkProof: undefined });
      if (!run) return executionRunNotFound();
      const refusal = admitExecutionRunCallerTurn(run, actionOptions?.authority, actionOptions?.runtimeAccountContext);
      if (refusal) return refusal;
      const turnAuthority = readRunTurnAuthority(actionOptions);
      const started = await params.manager.startTurnStream(parsed.runId, {
        message: parsed.message,
        ...(parsed.speechSegmentTargetChars !== undefined
          ? { speechSegmentTargetChars: parsed.speechSegmentTargetChars }
          : {}),
        ...(typeof parsed.displayMessage === 'string' ? { displayMessage: parsed.displayMessage } : {}),
        images: parsed.images,
        requestedBy: readRunRequestAttribution(params.context, sessionId, actionOptions?.runtimeAccountContext,
          readRunAdmission(sessionId, actionOptions?.runtimeAccountContext, actionOptions?.externalActionExecutionAuthorization).admittedAccountId),
        resume: parsed.resume,
        ...(turnAuthority ? { causalPermissionAuthority: turnAuthority } : {}),
      });
      if (!started.ok) {
        return { ok: false, error: started.error, errorCode: started.errorCode };
      }
      return { streamId: started.streamId };
    },
    executionRunStreamRead: async (sessionId, request, actionOptions) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const parsed = ExecutionRunTurnStreamReadRequestSchema.parse(request);
      if (!await params.manager.getForRequest(parsed.runId, sessionId, actionOptions?.requesterWorkAttributionV1, { refreshRetained: true, scopedWorkProof: undefined })) return executionRunNotFound();
      const read = await params.manager.readTurnStream(parsed.runId, {
        streamId: parsed.streamId,
        cursor: parsed.cursor,
        maxEvents: parsed.maxEvents,
        waitForEvents: parsed.waitForEvents,
        ...(actionOptions?.signal ? { signal: actionOptions.signal } : {}),
      });
      if (!read.ok) {
        return { ok: false, error: read.error, errorCode: read.errorCode };
      }
      return { streamId: read.streamId, events: read.events, nextCursor: read.nextCursor, done: read.done,
        ...(read.preparedInstructionsFor ? { preparedInstructionsFor: read.preparedInstructionsFor } : {}) };
    },
    executionRunStreamCancel: async (sessionId, request, actionOptions) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const parsed = ExecutionRunTurnStreamCancelRequestSchema.parse(request);
      if (!await params.manager.getForRequest(parsed.runId, sessionId, actionOptions?.requesterWorkAttributionV1, { refreshRetained: true, scopedWorkProof: undefined })) return executionRunNotFound();
      const cancelled = await params.manager.cancelTurnStream(parsed.runId, { streamId: parsed.streamId });
      if (!cancelled.ok) {
        return { ok: false, error: cancelled.error, errorCode: cancelled.errorCode };
      }
      return { ok: true };
    },
    executionRunCancelTurn: async (sessionId, request, actionOptions) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const { sideQuestion: _sideQuestion, ...turn } = request;
      const parsed = ExecutionRunCancelTurnRequestSchema.parse(turn);
      const run = await params.manager.getForRequest(parsed.runId, sessionId, actionOptions?.requesterWorkAttributionV1, { refreshRetained: true, scopedWorkProof: undefined });
      if (!run) return executionRunNotFound();
      const caller: RpcActionExecutorContext | undefined = actionOptions?.runtimeAccountContext;
      const signedSideQuestion = sessionId !== null && caller?.callerInputAuthorization?.binding.actionId === 'execution.run.cancel_turn';
      if ((run.intent === 'side_question' || signedSideQuestion) && !canControlSideQuestion(run, sessionId, caller)) {
        return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Only the person who asked can cancel this side question response' };
      }
      return await params.manager.cancelCurrentTurn(parsed.runId, { ...parsed, stoppedByPerson: isPersonRunStop(actionOptions) });
    },
    executionRunStop: async (sessionId, request, actionOptions) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const parsed = ExecutionRunGetRequestSchema.parse(request);
      const run = await (isBoundAgentRunCaller(sessionId, actionOptions?.runtimeAccountContext)
        ? readObservedRun(parsed.runId, sessionId, actionOptions)
        : params.manager.getForRequest(parsed.runId, sessionId, actionOptions?.requesterWorkAttributionV1, { refreshRetained: true, scopedWorkProof: undefined }));
      if (!run) return executionRunNotFound();
      if ((run.intent === 'side_question' || request.sideQuestion === true)
        && !canControlSideQuestion(run, sessionId, actionOptions?.runtimeAccountContext)) {
        return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Only the person who asked can stop this side question' };
      }
      const stopped = await params.manager.stop(parsed.runId, run, {
        stoppedByPerson: isPersonRunStop(actionOptions),
      });
      if (!stopped.ok) {
        return {
          ok: false,
          error: stopped.error ?? 'Stop failed',
          errorCode: stopped.errorCode ?? 'execution_run_failed',
        };
      }
      return { ok: true, status: stopped.status, ...(stopped.outcome ? { outcome: stopped.outcome } : {}),
        ...(stopped.queuedPersonMessageCount === undefined ? {} : { queuedPersonMessageCount: stopped.queuedPersonMessageCount }) };
    },
    executionRunAction: async (sessionId, request, opts) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const parsed = ExecutionRunActionRequestSchema.parse(request);
      const runState = await params.manager.getForRequest(parsed.runId, sessionId, opts?.requesterWorkAttributionV1, { refreshRetained: true, scopedWorkProof: undefined });
      // Triage may outlive its Run, but never reaches a Run attached to another Session.
      if (!runState && (parsed.actionId !== 'review.triage'
        || (sessionId !== null && params.manager.hasAttachedRun(parsed.runId)))) return executionRunNotFound();
      // Only a Review's next Run takes over this Run's model and access. Other actions name their own.
      // With another reviewer the next Run names its own Agent and model.
      const newRound = parsed.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 ? ReviewNativeNewRoundInputV1Schema.safeParse(parsed.input ?? {}) : null;
      const reviewer = newRound?.data?.reviewer;
      const refusal = runState ? admitExecutionRunCallerTurn(reviewer
        ? { ...runState, launch: undefined, ...readChangedReviewRun(reviewer) } : runState, opts?.authority,
        isReviewRunStartActionIdV1(parsed.actionId) ? opts?.runtimeAccountContext : undefined) : null;
      if (refusal) return refusal;
      if (isRuntimeActionIdV1(parsed.actionId)) {
        if (sessionId === null) {
          return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Runtime actions require a Session scope' };
        }
        return runtimeActionResultToExecutionRunActionResponse(await executeRuntimeActionFromRunAction(
          parsed.actionId,
          parsed.input,
          {
            defaultSessionId: sessionId,
            approvalProfileId: runState?.approvalProfileId ?? null,
            approvalProfileTeamOrGroupDerived: runState?.approvalProfileTeamOrGroupDerived === true,
            ...(opts?.serverId ? { serverId: opts.serverId } : {}),
            ...(opts?.authority ? { authority: opts.authority } : {}),
            ...(opts?.actionCaller ? { actionCaller: opts.actionCaller } : {}),
            actionRequestAttributionV1: opts?.runtimeAccountContext?.actionRequestAttributionV1,
            ...(opts?.runtimeAccountId ? { runtimeAccountId: opts.runtimeAccountId } : {}),
            runtimeRunId: parsed.runId,
            ...(opts?.actionRequestId ? { actionRequestId: opts.actionRequestId } : {}),
            ...(opts?.externalActionCredential ? { externalActionCredential: opts.externalActionCredential } : {}),
            ...(opts?.externalActionExecutionAuthorization
              ? { externalActionExecutionAuthorization: opts.externalActionExecutionAuthorization }
              : {}),
            ...(opts?.signExternalActionApprovalInput
              ? { signExternalActionApprovalInput: opts.signExternalActionApprovalInput }
              : {}),
            ...(opts?.externalActionTarget ? { externalActionTarget: opts.externalActionTarget } : {}),
            ...(opts?.defaultSessionMachineId ? { defaultSessionMachineId: opts.defaultSessionMachineId } : {}),
            ...(opts?.effectiveCallerPermissionMode
              ? { callerPermissionMode: opts.effectiveCallerPermissionMode }
              : {}),
            ...(opts?.causalPermissionAuthority
              ? { causalPermissionAuthority: opts.causalPermissionAuthority }
              : {}),
          },
          readRunInvocation(opts?.runtimeAccountContext)?.protectedSettings,
        ));
      }
      const projectLaunchContext = readProjectLaunchContext(opts?.runtimeAccountContext);
      const startsReview = isReviewRunStartActionIdV1(parsed.actionId);
      const scopedRoundRequester = parsed.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 && sessionId === null
        ? readRequesterAccountActionContext((opts?.runtimeAccountContext as RpcActionExecutorContext | undefined)?.callerInputAuthorization
          ?? opts?.externalActionExecutionAuthorization) : null;
      const bringsScopedReviewer = scopedRoundRequester?.reviewRoles !== undefined
        && (runState?.roleId ?? resolveExecutionRunImplicitRoleIdV1('review')) === resolveExecutionRunImplicitRoleIdV1('review');
      const keptReview = readRunInvocation(opts?.runtimeAccountContext)?.keptReviewAdmission;
      const continued = keptReview && readRestrictedReviewTurnBindingV1(keptReview.binding);
      if (continued) {
        const retained = ReviewRoundBindingV1Schema.safeParse(readRecord(runState?.intentInput).reviewRound);
        if (runState?.intent !== 'review' || runState.requesterWorkAttributionV1?.accountId !== keptReview.binding.accountId
          || continued.target.sessionId !== sessionId || !retained.success || retained.data.reviewId !== continued.reviewId) {
          return { ok: false, errorCode: 'review_record_unavailable', error: 'review_record_unavailable' };
        }
        // The continuation uses the admitted Run's reviewer and engine.
        if (newRound?.success && newRound.data.reviewer !== undefined) {
          return { ok: false, errorCode: 'review_key_mismatch', error: 'review_key_mismatch' };
        }
      }
      const scopedAuthorization = (opts?.runtimeAccountContext as RpcActionExecutorContext | undefined)?.callerInputAuthorization
        ?? opts?.externalActionExecutionAuthorization;
      const scopedRound = scopedAuthorization && isPlainRestrictedReviewNewRoundBindingV1(scopedAuthorization.binding)
        ? scopedAuthorization.binding.reviewNewRound : undefined;
      if (scopedRound) {
        const retained = ReviewRoundBindingV1Schema.safeParse(readRecord(runState?.intentInput).reviewRound);
        if (!newRound?.success || sessionId !== null || !retained.success || retained.data.reviewId !== scopedRound.reviewId) {
          return { ok: false, errorCode: 'review_record_unavailable', error: 'review_record_unavailable' };
        }
        if (!readScopedRunSignIns(scopedAuthorization)) return refuseActionOnSessionWithoutRequesterSignInV1();
      }
      const childContext = runState && startsReview && !bringsScopedReviewer && !keptReview && !scopedRound
        // The Role is prepared for the request that asked for this Run, as a start's is.
        ? await prepareRoleStartContext({ ...opts, ...opts?.runtimeAccountContext }, {
            roleId: runState.roleId, intent: runState.intent, sessionId: runState.sessionId,
            backendTarget: runState.backendTarget, cwd: runState.launch?.cwd,
          }, params.context.resolveAgentStartContext)
        : { ok: true as const, context: opts ?? {} };
      if (!childContext.ok) return childContext;
      const readNativeOfferedModel = runState && startsReview && sessionId === null
        ? readDetachedRunRequester(childContext.context.externalActionExecutionAuthorization, projectLaunchContext).readNativeOfferedModel : undefined;
      const reviewContext = startsReview
        ? opts?.runtimeAccountContext as RpcActionExecutorContext | undefined : undefined;
      const agentStart = startsReview ? childContext.context.agentStartContext : undefined;
      const callingRunId = sessionId === null ? undefined : reviewContext?.runtimeRunId
        ?? (agentStart?.caller.kind === 'session' && agentStart.caller.sessionId === sessionId
          ? agentStart.attachedCallerRunId : undefined);
      const callingRunRequester = callingRunId && sessionId !== null
        ? readCallingRunRequester(await params.manager.getForRequest(callingRunId, sessionId, opts?.requesterWorkAttributionV1, { scopedWorkProof: undefined }),
          reviewContext, params.context.runtimeAccountId) : undefined;
      let reviewRoundCustody: ExecutionRunReviewRoundCustody | undefined;
      let canUseInstalledAccount = false;
      if (callingRunRequester) {
        reviewRoundCustody = {
          installedReviewCustody: 'refused',
          requesterWorkAttributionV1: callingRunRequester.requesterWorkAttributionV1,
          admittedAccountId: callingRunRequester.admittedAccountId,
          admittedWithoutAccount: callingRunRequester.admittedWithoutAccount,
        };
      } else if (scopedRound && scopedAuthorization) {
        reviewRoundCustody = {
          requesterReviewPorts: bindAdmittedReviewRunPorts(scopedAuthorization),
          installedReviewCustody: 'refused',
          requesterExecutionAuthorization: scopedAuthorization,
          requesterWorkAttributionV1: projectRpcRequesterWorkAttribution({ callerInputAuthorization: scopedAuthorization }, params.context.serverId),
          admittedAccountId: scopedAuthorization.binding.accountId,
        };
      } else if (startsReview && keptReview) {
        reviewRoundCustody = {
          requesterReviewPorts: bindAdmittedReviewRunPorts(keptReview),
          installedReviewCustody: 'refused',
          requesterExecutionAuthorization: keptReview,
          ...(runState?.guestWorkKey ? { guestWorkKey: runState.guestWorkKey } : {}),
          requesterWorkAttributionV1: runState?.requesterWorkAttributionV1,
          admittedAccountId: runState?.admittedAccountId,
          admittedWithoutAccount: runState?.admittedWithoutAccount,
        };
      } else if (startsReview) {
        const requesterReviewPorts = bindRequesterReviewRunPorts({
          held: readRunInvocation(opts?.runtimeAccountContext)?.heldReviewRunKey,
          authorization: reviewContext?.callerInputAuthorization ?? opts?.externalActionExecutionAuthorization
            ?? projectLaunchContext?.ingress?.callerInputAuthorization,
          bootstrap: projectLaunchContext?.requester?.bootstrap ?? reviewContext?.requesterSessionBootstrap,
        });
        canUseInstalledAccount = await canUseLocalRuntimeReviewAccount(
          reviewContext ?? { ...opts, serverId: opts?.serverId ?? params.context.serverId },
          params.context.runtimeAccountId ?? null, params.context.serverId);
        const ownerReceipt = reviewContext?.rpcSessionAuthorization;
        const retainedRequester = runState?.requesterWorkAttributionV1;
        // Home admits a direct Session owner without exporting a new Machine stamp.
        // This exact Session can continue its saved requester only for its own Account.
        const sessionOwnerRequester = canUseInstalledAccount && sessionId !== null
          && ownerReceipt?.kind === 'session.write' && ownerReceipt.authority === 'sessionOwner'
          && ownerReceipt.sessionId === sessionId && retainedRequester?.accountId === params.context.runtimeAccountId
          && retainedRequester?.serverId === params.context.serverId ? retainedRequester : undefined;
        reviewRoundCustody = {
          requesterReviewPorts,
          installedReviewCustody: canUseInstalledAccount ? undefined : 'refused',
          requesterWorkAttributionV1: projectRpcRequesterWorkAttribution(reviewContext, params.context.serverId)
            ?? opts?.requesterWorkAttributionV1 ?? sessionOwnerRequester,
          ...readRunAdmission(sessionId, reviewContext, opts?.externalActionExecutionAuthorization),
        };
      }
      async function readRoundAccountExecutor(preferInstalledAccount = false) {
        if (!reviewContext) return undefined;
        const { callerInputAuthorization, externalActionExecutionAuthorization, rpcSessionAuthorization: _ownerReceipt,
          ...ownContext } = reviewContext;
        const authorization = preferInstalledAccount && canUseInstalledAccount
          ? undefined
          : callerInputAuthorization ?? externalActionExecutionAuthorization;
        const reader = authorization ? authorization.requesterAccountExecutor
          : canUseInstalledAccount ? await params.context.resolveOwnAccountActionExecutor?.(opts?.signal) : undefined;
        if (!reader) return undefined;
        const context = authorization ? { ...reviewContext, externalActionExecutionAuthorization: authorization }
          : { ...ownContext, serverIdentityId: ownContext.serverIdentityId ?? params.context.readHomeServerIdentityId?.() ?? undefined };
        return { context, execute: reader.execute.bind(reader) };
      }
      const reviewRoundCapture = parsed.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 && reviewContext && !callingRunRequester ? {
        signal: opts?.signal,
        readDocumentEdition: async (subject: Parameters<typeof readReviewDocumentEditionV1>[0]): ReturnType<typeof readReviewDocumentEditionV1> => {
          // An omitted edition comes from the admitted retained Review. Its signed root
          // declares no Document read; only an admitted own Account can read its latest edition.
          const reader = await readRoundAccountExecutor(subject.bodyVersion === undefined);
          return reader ? await readReviewDocumentEditionV1(subject, reader.context, reader.execute)
            : { ok: false, errorCode: 'requester_account_context_unavailable', error: 'requester_account_context_unavailable' };
        },
        bindTaskReturn: async (reviewId: string, subject: Parameters<typeof bindReviewRoundTaskReturnV1>[1],
          comparison: Parameters<typeof bindReviewRoundTaskReturnV1>[2]): ReturnType<typeof bindReviewRoundTaskReturnV1> => {
          const reader = await readRoundAccountExecutor();
          return reader && await bindReviewRoundTaskReturnV1(reviewId, subject, comparison, reader.context, reader.execute);
        },
        // A signed request reads with its own Account executor. An unsigned one reads with this
        // Session's Account only when the round was admitted to that sign-in above.
        readPullRequestComparisonPage: createPullRequestComparisonPageReader(async (action, input) => {
          const ownExecutor = canUseInstalledAccount && !reviewContext.externalActionExecutionAuthorization
            ? await params.context.resolveOwnAccountActionExecutor?.(opts?.signal) ?? undefined : undefined;
          // The admission above consumed the Session owner's receipt; the read is the Account's own call.
          const { rpcSessionAuthorization: _ownerReceipt, ...ownContext } = reviewContext;
          const result = await executeScmSourceReadForRequester(ownExecutor, action, input, ownExecutor ? ownContext : reviewContext);
          if (!result.ok) throw createActionExecuteFailureError(result);
          return result.result;
        }),
      } : undefined;
      const callerContext = opts?.runtimeAccountContext;
      const turnAuthority = readRunTurnAuthority(opts);
      const protectedSettings = readRunInvocation(callerContext)?.protectedSettings;
      const detachedReviewPromptBehavior = startsReview && sessionId === null
        ? readRequesterReviewCodingPromptBehavior(scopedAuthorization) : undefined;
      const accountSettings = detachedReviewPromptBehavior
        ? { ...protectedSettings, codingPromptBehaviorV1: detachedReviewPromptBehavior } : protectedSettings;
      const acted = await params.manager.applyAction(parsed.runId, {
        actionId: parsed.actionId,
        input: parsed.input,
        ...(callerContext ? { caller: {
          surface: callerContext.surface,
          authority: callerContext.authority,
          actionCaller: callerContext.actionCaller,
          externalActionCredential: callerContext.externalActionCredential,
          externalActionExecutionAuthorization: callerContext.externalActionExecutionAuthorization,
          rpcSessionAuthorization: callerContext.rpcSessionAuthorization,
          requesterWorkAttributionV1: projectRpcRequesterWorkAttribution(callerContext, params.context.serverId),
        } } : {}),
      }, {
        requestedBy: readRunRequestAttribution(params.context, sessionId, callerContext,
          readRunAdmission(sessionId, callerContext, opts?.externalActionExecutionAuthorization).admittedAccountId),
        ...(projectLaunchContext ? { projectLaunchContext } : {}),
        ...(childContext.context.agentStartContext ? { agentStartContext: childContext.context.agentStartContext } : {}),
        ...(accountSettings ? { accountSettings } : {}),
        ...(reviewRoundCapture ? { reviewRoundCapture } : {}),
        ...(reviewRoundCustody ? { reviewRoundCustody } : {}),
        ...(readNativeOfferedModel
          ? { readNativeOfferedModel: (request: Parameters<typeof readNativeOfferedModel>[0], signal?: AbortSignal) => (
              readNativeOfferedModel(request, signal ?? opts?.signal)
            ) }
          : {}),
        ...(turnAuthority ? { causalPermissionAuthority: turnAuthority } : {}),
        ...(opts?.effectiveCallerPermissionMode
          ? { effectiveCallerPermissionMode: opts.effectiveCallerPermissionMode }
          : {}),
      });
      if (!acted.ok) {
        return carryActionFailureDiagnostic(
          readActionFailureEnvelope({
            ...acted,
            ok: false,
            errorCode: acted.errorCode ?? 'execution_run_action_not_supported',
            error: acted.error ?? 'Unsupported',
          }) ?? {
            ok: false,
            error: acted.error ?? 'Unsupported',
            errorCode: acted.errorCode ?? 'execution_run_action_not_supported',
            ...(acted.details !== undefined ? { details: acted.details } : {}),
          },
          acted,
        );
      }
      return {
        ok: true as const,
        ...(typeof acted.updatedToolResult !== 'undefined' ? { updatedToolResult: acted.updatedToolResult } : {}),
        ...(typeof acted.result !== 'undefined' ? { result: acted.result } : {}),
      };
    },
    executionRunWait: async (sessionId, request, opts) => {
      const disabled = ensureEnabled();
      if (disabled) return disabled;
      if (!isAuthoritativeScope(sessionId)) return executionRunScopeMismatch();
      const runId = typeof request.runId === 'string' ? request.runId.trim() : '';
      if (!runId) return invalidParams();

      // Start-and-wait has already admitted exactly one run. Reuse the shared
      // observer with this daemon's fixed scope; it only reads that run and
      // never retries, stops, or retargets it when observation is interrupted.
      const starter = opts?.runtimeAccountContext ? readAdmittedAgentStarterV1(opts.runtimeAccountContext) : undefined;
      let releaseWait: (() => void) | undefined;
      try {
        const waited = await waitForExecutionRunTerminal({
          runId,
          timeoutMs: normalizeExecutionRunWaitTimeoutMs(request.timeoutSeconds),
          ...(request.condition ? { condition: request.condition } : {}),
          ...(request.after ? { after: request.after } : {}),
          ...(opts?.signal ? { signal: opts.signal } : {}),
          waitForTerminal: async (observedRunId, signal) => {
            await params.manager.waitForTerminal(observedRunId, { signal });
          },
          waitForChange: (observedRunId, signal) => params.manager.waitForRunStateChange(observedRunId, signal),
          hasWaitingInput: async (observedRunId, signal) =>
            await params.manager.hasWaitingRunInput?.(observedRunId, signal) ?? false,
          readRun: async ({ runId: observedRunId }, signal) => {
            const run = await readObservedRun(observedRunId, sessionId, opts);
            signal.throwIfAborted();
            if (!run) {
              return { ok: false, code: 'execution_run_not_found', message: 'Not found' } as const;
            }
            const result = await projectExecutionRunGetResponse(run, {
              includeStructured: true, requesterAccountId: readRunObservationAccountId(sessionId, opts),
            }, params.manager);
            signal.throwIfAborted();
            if (result && !releaseWait) releaseWait = params.manager.observeRunWait?.(observedRunId, starter);
            return result
              ? { ok: true, data: result } as const
              : { ok: false, code: 'execution_run_not_found', message: 'Not found' } as const;
          },
        });
        if (request.condition === undefined && waited.ok && waited.status === 'running'
          && 'disposition' in waited && waited.disposition !== 'observation_timeout'
          && (waited.disposition === 'needs_attention' || waited.result.run.waitingFor
            || waited.result.run.inputTurns?.last?.state !== 'completed'
            || !waited.result.run.inputTurns.last.result)) {
          const { latestToolResult: _prior, structuredMeta: _details, reviewFindings: _findings, ...result } = waited.result;
          const { inputTurns } = result.run;
          if (inputTurns?.last?.state === 'completed' && (waited.disposition === 'needs_attention' || result.run.waitingFor)) {
            const { last: _priorTurn, ...current } = inputTurns;
            return { ...waited, result: { ...result, run: { ...result.run, inputTurns: current } } };
          }
          return { ...waited, result };
        }
        return waited;
      } finally {
        releaseWait?.();
      }
    },
    runtimeActionExecute,

    sessionOpen: unsupportedActionDependency,
    sessionFork: unsupportedActionDependency,
    sessionRollback: unsupportedActionDependency,
    sessionSpawnNew: unsupportedActionDependency,

    pathsListRecent: unsupportedActionDependency,
    machinesList: unsupportedActionDependency,
    serversList: unsupportedActionDependency,
    reviewEnginesList: unsupportedActionDependency,
    agentsBackendsList: unsupportedActionDependency,
    agentsModelsList: unsupportedActionDependency,

    sessionSendMessage: unsupportedActionDependency,
    sessionModeSet: unsupportedActionDependency,
    sessionModesList: unsupportedActionDependency,

    sessionTargetPrimarySet: unsupportedActionDependency,
    sessionTargetTrackedSet: unsupportedActionDependency,
    sessionList: params.context.sessionId && params.context.sessionList
      ? params.context.sessionList
      : unsupportedSessionListDependency,
    sessionActivityGet: unsupportedActionDependency,

    resetGlobalVoiceAgent: unsupportedActionDependency,

    daemonMemorySearch: unsupportedActionDependency,
    daemonMemoryGetWindow: unsupportedActionDependency,
    daemonMemoryEnsureUpToDate: unsupportedActionDependency,

    ...(params.approvalDeps ?? {}),

    // Child Actions read the retained Run's selection through the same Account policy provider.
    readApprovalProfile: (id, context) => {
      const read = () => readBoundCliApprovalProfile(actionsSettingsProvider, id, context.signal);
      return params.context.serverUrl ? runWithServerHttpBaseUrl(params.context.serverUrl, read) : read();
    },

    isActionEnabled: (id, ctx) => isProtectedRunObservation(params.context, id)
      || isProtectedRunStopOrCancel(params.context, id) || isActionEnabledByActionsSettings(
      id,
      readRunInvocation(ctx)?.protectedSettings?.actionsSettingsV1 ?? actionsSettingsProvider.getActionsSettings(),
      {
        surface: ctx.surface ?? null,
        placement: ctx.placement ?? null,
      },
    ),
  };
  return actionDeps;
}

async function prepareRoleStartContext(
  context: RpcActionExecutorContext,
  input: Readonly<Record<string, unknown>>,
  resolveAgentStartContext: ExecutionRunRpcHandlerContext['resolveAgentStartContext'],
): Promise<Readonly<{ ok: true; context: RpcActionExecutorContext }> | Extract<Awaited<ReturnType<RpcActionExecutor['execute']>>, { ok: false }>> {
  if (typeof input.roleId !== 'string' || context.agentStartContext) return { ok: true, context };
  let refusal: NonNullable<ExecutionRunStartFailureDetailsV1['executionRunStart']['refusal']> = {
    code: 'agent_start_context_unavailable', phase: 'agent_start_context',
  };
  let resolved: Awaited<ReturnType<NonNullable<ActionExecutorDeps['resolveAgentStartContext']>>> | undefined;
  let errorCode = 'target_unavailable';
  try {
    resolved = await resolveAgentStartContext?.(context, undefined, input);
  } catch (error) {
    const code = readRpcErrorCode(error) ?? (error && typeof error === 'object' && 'code' in error ? error.code : undefined);
    const reason = WorkflowTargetUnavailableReasonV1Schema.safeParse(
      code === 'account_role_overrides_unavailable' ? 'role_overrides_unavailable' : code);
    if (!reason.success) throw error;
    refusal = { code: reason.data, phase: 'agent_start_context' };
    errorCode = typeof code === 'string' ? code : 'target_unavailable';
    context.recordActionStartDiagnostic?.({ phase: 'agent_start_context', refusalReason: reason.data });
    resolved = null;
  }
  if (resolved && 'ok' in resolved) return { ...resolved,
    details: withExecutionRunStartFailureDetails(resolved.details, 'noRunCreated') };
  if (!resolved) return { ok: false, errorCode,
    error: 'The selected role cannot be prepared for this Session. Check its Account and role availability.',
    details: withExecutionRunStartFailureDetails({ executionRunStart: {
      v: 1, runCreation: 'noRunCreated', refusal,
    } }, 'noRunCreated') };
  return { ok: true, context: { ...context, agentStartContext: resolved } };
}

function isProtectedRunObservation(context: ExecutionRunRpcActionContext, actionId: string): boolean {
  return context.sessionId !== null && hasProtectedObservationScope(context)
    && isExecutionRunObservationActionIdV1(actionId);
}

function isProtectedRunStopOrCancel(context: ExecutionRunRpcActionContext, actionId: string): boolean {
  if (context.sessionId === null || !hasProtectedObservationScope(context)) return false;
  const method = findActionSpec(actionId)?.bindings?.rpcMethod;
  return method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP || method === SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1;
}

function isBoundAgentRunCaller(sessionId: string | null, caller: RpcActionExecutorContext | undefined): boolean {
  return sessionId !== null && caller?.surface === 'agent'
    && caller.actionCaller?.kind === 'session' && caller.actionCaller.sessionId === sessionId;
}

/**
 * Run observation reads Run records, not Account settings. A Session that either holds a protected
 * requester's settings or is a scoped (guest) Session with no settings custody authorizes it by the
 * admitted requester and never falls back to the installed Account's settings.
 */
function hasProtectedObservationScope(context: Pick<ExecutionRunRpcActionContext, 'readProtectedRunSettings' | 'guestSessionRequesterAccountId'>): boolean {
  return context.readProtectedRunSettings !== undefined || context.guestSessionRequesterAccountId !== undefined;
}

/**
 * Decided once at Run admission: a detached Run started by an admitted Workflow
 * keeps that Workflow's accepted origin Session, whose SCM evidence it reads.
 */
function readAdmittedWorkflowOriginSessionId(sessionId: string | null,
  actionOptions: Readonly<{ workflowRunId?: string; runtimeAccountContext?: ActionExecutorContext
    & Pick<RpcActionExecutorContext, 'executionRunWorkflowOriginSessionId'> }> | undefined): string | undefined {
  return sessionId === null && actionOptions?.workflowRunId
    ? actionOptions.runtimeAccountContext?.executionRunWorkflowOriginSessionId : undefined;
}

/**
 * A guest's own follow-up or another round of the Review they started in their Session. It goes on under the
 * admission that Review started with; the computer's own Account never stands in for it.
 */
async function readKeptGuestReview(
  host: ExecutionRunRpcActionContext,
  manager: ExecutionRunRpcActionDepsParams['manager'],
  actionId: string,
  input: unknown,
  caller: RpcActionExecutorContext | undefined,
): Promise<Readonly<{ authorization: ExternalActionExecutionAuthorizationV1 }> | ExecutionRunRpcFailure | null> {
  const { sessionId } = host;
  const request = readRecord(input);
  const admittedRound = caller?.admittedReviewRound;
  const guestAccountId = host.guestSessionRequesterAccountId ?? (admittedRound ? host.runtimeAccountId : undefined);
  const refusesReview = () => admittedRound ? executionRunNotFound() : null;
  if (!guestAccountId || sessionId === null || actionId !== EXECUTION_RUN_ACTION_ACTION_ID_V1
    || typeof request.actionId !== 'string' || !isReviewRunStartActionIdV1(request.actionId) || typeof request.runId !== 'string'
    || !caller || caller.agentAuthoredContent || caller.contentFromAnotherPerson
    || caller.actionRequestAttributionV1 || caller.runtimeRunId) return refusesReview();
  if (admittedRound) {
    if (request.actionId !== REVIEW_NEW_ROUND_ACTION_ID_V1 || admittedRound.runId !== request.runId
      || admittedRound.sessionId !== sessionId || admittedRound.accountId !== guestAccountId
      || caller.surface !== 'cli' || caller.authority !== 'account_automation' || caller.actionCaller?.kind !== 'host'
      || readRunSessionWriteReceipt(sessionId, caller.rpcSessionAuthorization)?.authority !== 'sessionOwner') {
      return executionRunNotFound();
    }
  } else if (!isPresentSessionOwnerRunRequest(host, caller)) return null;
  const run = await manager.getForRequest(request.runId.trim(), sessionId, caller.requesterWorkAttributionV1,
    { protectedObservationAccountId: guestAccountId, scopedWorkProof: undefined });
  if (run?.intent !== 'review' || run.requesterWorkAttributionV1?.accountId !== guestAccountId) return refusesReview();
  if (admittedRound && readRecord(readRecord(run.intentInput).reviewRound).reviewId !== admittedRound.reviewId) return executionRunNotFound();
  const authorization = run.executionAuthorization;
  if (authorization?.binding.accountId !== guestAccountId) {
    return { ok: false, errorCode: 'review_record_unavailable',
      error: 'This computer no longer has its record of this Review. Start a new Review.' };
  }
  try {
    // Home answers with this person's access to the computer and the Review as it is now.
    await bindAdmittedReviewRunPorts(authorization).reviewRecords.read(deriveAdmittedDetachedReviewIdV1(authorization.binding));
  } catch (error) {
    return carryActionFailureDiagnostic(parseActionExecuteFailure(error) ?? executionRunSetupFailure(error), error);
  }
  return { authorization };
}

export function createExecutionRunRpcActionExecutor(
  inputParams: ExecutionRunRpcActionDepsParams,
): RpcActionExecutor {
  const actionsSettingsProvider = inputParams.actionsSettingsProvider ?? createActionSettingsProvider();
  const params = { ...inputParams, actionsSettingsProvider };
  const deps = createExecutionRunRpcActionDeps(params);
  const defaultExecutor = createActionExecutor(deps);
  return {
    execute: async (actionId, input, callerContext) => {
      const host = params.context;
      const operand = readRecord(input);
      const wrappedStart = actionId === EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1 && !operand.runId && operand.resume !== true;
      const directStart = actionId === EXECUTION_RUN_START_ACTION_ID_V1;
      const startOperand = wrappedStart ? readRecord(operand.start) : operand;
      let sessionStarter: RpcActionExecutorContext['admittedSessionRunStarter'];
      if ('guestWorkKeyHandoff' in startOperand) {
        const { guestWorkKeyHandoff, ...start } = startOperand;
        const refuse = () => ({ ...refuseActionOnSessionWithoutRequesterSignInV1(),
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') });
        const admission = callerContext?.machineAdmission;
        const homeId = host.readHomeServerIdentityId?.();
        const sessionId = host.sessionId;
        const machineId = host.machineId;
        const accountId = host.guestSessionRequesterAccountId ?? host.runtimeAccountId;
        if ((!directStart && !wrappedStart) || !homeId || !sessionId || !machineId || !accountId
          || !isPresentSessionOwnerRunRequest(host, callerContext) || callerContext.admittedSessionRunStarter
          || callerContext.agentAuthoredContent || callerContext.contentFromAnotherPerson
          || (callerContext.actingAccountId && callerContext.actingAccountId !== accountId)
          || (admission ? admission.actorAccountId !== accountId || admission.custodianAccountId === accountId
            || admission.machineId !== machineId : !host.guestSessionRequesterAccountId)) return refuse();
        const sessionScope = { ...callerContext, defaultSessionId: sessionId };
        if (resolveExecutionRunScope(operand, sessionScope) !== sessionId
          || resolveExecutionRunScope(start, sessionScope) !== sessionId) return refuse();
        const handoff = SessionRunStartWorkKeyHandoffV1Schema.safeParse(guestWorkKeyHandoff);
        const installation = readInstallationIdentityIfExistsSync();
        if (!handoff.success || !installation || (admission && installation.installationId !== admission.installationId)) return refuse();
        input = wrappedStart ? { ...operand, start } : start;
        const { installationId } = installation;
        const guestWorkKey = await withInstallationXWingIdentity(installation, installationXWing =>
          openSessionRunStartWorkKeyV1({ handoff: handoff.data, installationXWing,
            homeId, accountId, machineId, installationId, sessionId, request: input }));
        if (!guestWorkKey) return refuse();
        try {
          sessionStarter = { sessionId, accountId, guestWorkKey: encodeBase64(guestWorkKey) };
        } finally {
          guestWorkKey.fill(0);
        }
      }
      const starter = callerContext?.admittedSessionRunStarter;
      const guestRequester = host.guestSessionRequesterAccountId;
      // The private Session channel restored this Review's scoped loan for the guest.
      // The Session has no signed-in runtime Account to match in that case.
      const reviewStartAuthorization = callerContext?.externalActionExecutionAuthorization;
      const reviewStartBinding = reviewStartAuthorization?.binding;
      const scopedReviewStart = guestRequester !== undefined && readRecord(input).intent === 'review'
        && reviewStartBinding !== undefined && isScopedReviewStartBindingV1(reviewStartBinding)
        && (reviewStartBinding.accountEncryptionMode === 'plain'
          || readRequesterReviewKey(reviewStartAuthorization)?.runSignIns !== undefined);
      const admittedGuestStart = actionId === EXECUTION_RUN_START_ACTION_ID_V1 && callerContext?.bypassApprovals === true
        && !callerContext.agentAuthoredContent && (!callerContext.actionCaller || callerContext.actionCaller.kind === 'host')
        && starter && !starter.useSessionSelection && starter.sessionId === host.sessionId
        && starter.accountId === (scopedReviewStart ? guestRequester : host.runtimeAccountId)
        && resolveExecutionRunScope(input, { ...callerContext, defaultSessionId: starter.sessionId }) === starter.sessionId;
      const restrictedStart = callerContext?.admittedRestrictedSessionRunStart;
      const guestHomeId = host.readHomeServerIdentityId?.();
      const requesterCause = callerContext?.actionRequestAttributionV1;
      const requester = requesterCause?.requester;
      const attachedCallerRunId = callerContext?.agentStartContext?.attachedCallerRunId;
      const attachedCallerRun = restrictedStart && !requesterCause && attachedCallerRunId && host.sessionId !== null
        ? await params.manager.getForRequest(attachedCallerRunId, host.sessionId, callerContext?.requesterWorkAttributionV1,
          { scopedWorkProof: undefined })
        : null;
      // A named requester decides; without one the Session's own Agent or the guest's own Run may start a helper.
      const startedForGuest = requesterCause
        ? !requesterCause.fromAnotherPerson && requester?.accountId === guestRequester && requester?.serverId === guestHomeId
        : !attachedCallerRunId || attachedCallerRun?.admittedAccountId === guestRequester;
      const admittedRestrictedStart = restrictedStart && guestRequester && guestHomeId && callerContext
        && actionId === EXECUTION_RUN_START_ACTION_ID_V1 && callerContext.authority === 'account_automation'
        && !callerContext.sessionActionOrigin && !callerContext.callerInputAuthorization && !callerContext.externalActionExecutionAuthorization
        && isBoundAgentRunCaller(host.sessionId, callerContext) && restrictedStart.sessionId === host.sessionId
        && restrictedStart.accountId === guestRequester
        && resolveExecutionRunScope(input, { ...callerContext, defaultSessionId: restrictedStart.sessionId }) === restrictedStart.sessionId
        && readBackgroundRunAgentTargetV1(input)?.key === restrictedStart.targetKey
        && startedForGuest;
      if (restrictedStart && !admittedRestrictedStart) {
        return { ...refuseActionOnSessionWithoutRequesterSignInV1(), details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
      }
      if (admittedRestrictedStart && callerContext) {
        callerContext = {
          ...callerContext,
          bypassApprovals: true,
          agentStartWorkDepth: restrictedStart.agentStartAdmission.workDepth,
          agentStartWorkspaceWrites: restrictedStart.agentStartAdmission.workspaceWrites,
          actionRequestAttributionV1: {
            requestRef: requesterCause?.requestRef ?? callerContext.actionRequestId ?? randomUUID(),
            requester: requester ?? { serverId: guestHomeId, accountId: guestRequester },
            persona: { serverId: guestHomeId, sessionId: restrictedStart.sessionId },
            origin: requesterCause?.origin ?? null,
          },
        };
      }
      let appliedSessionSelection: RunInvocation['appliedSessionSelection'];
      let brokeredSessionRequesterAccountId: RunInvocation['brokeredSessionRequesterAccountId'];
      if (guestRequester && !admittedGuestStart && !admittedRestrictedStart
        && (isAgentStartActionV1(actionId) || actionId === EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1)) {
        const refuse = () => ({ ...refuseActionOnSessionWithoutRequesterSignInV1(),
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') });
        const request = readRecord(input);
        const directStart = actionId === EXECUTION_RUN_START_ACTION_ID_V1;
        const wrappedStart = actionId === EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1 && !request.runId && request.resume !== true;
        const start = directStart ? request : readRecord(request.start);
        const sessionId = host.sessionId;
        if ((!directStart && !wrappedStart) || !sessionId
          || !isPresentSessionOwnerRunRequest(host, callerContext) || callerContext.agentAuthoredContent
          || callerContext.contentFromAnotherPerson || callerContext.actionRequestAttributionV1
          || callerContext.admittedSessionRunStarter
          || (callerContext.machineAdmission && callerContext.machineAdmission.actorAccountId !== guestRequester)
          || (callerContext.actingAccountId && callerContext.actingAccountId !== guestRequester)
          || resolveExecutionRunScope(request, callerContext) !== sessionId
          || resolveExecutionRunScope(start, callerContext) !== sessionId
          || startsRunOnAgentDefaultAccountV1(EXECUTION_RUN_START_ACTION_ID_V1, start)) return refuse();

        const applied = await params.manager.readAppliedRunSelection?.(sessionId, callerContext.signal);
        if (applied?.status === 'applied') {
          const model = applied.teamCredentialModel;
          if (model?.deliveryMode !== 'brokered'
            || Object.values(applied.connectedServices?.bindingsByServiceId ?? {}).some(binding =>
              binding.source !== 'team_resource' || binding.deliveryMode !== 'brokered' || binding.resourceId !== model.resourceId)) {
            return refuse();
          }
        }
        const selected = admitSharedSessionRunSelection(start, applied, 'owner_choice');
        if (!selected.ok) return selected;
        appliedSessionSelection = selected.selection;
        brokeredSessionRequesterAccountId = guestRequester;
        input = directStart ? selected.input : { ...request, start: selected.input };
      }
      if (actionId === EXECUTION_RUN_START_ACTION_ID_V1 && callerContext && starter?.useSessionSelection) {
        const sessionId = host.sessionId;
        if (!sessionId || starter.sessionId !== sessionId
          || resolveExecutionRunScope(input, { ...callerContext, defaultSessionId: sessionId }) !== sessionId) return invalidParams();
        const selected = admitSharedSessionRunSelection({ ...readRecord(input), sessionId },
          await params.manager.readAppliedRunSelection?.(sessionId, callerContext.signal));
        if (!selected.ok) return selected;
        const ownerAccountId = (await host.readRequesterWorkAttributionV1?.())?.accountId ?? host.runtimeAccountId;
        const homeId = host.readHomeServerIdentityId?.() ?? host.serverId;
        const actionRequestAttributionV1 = readRunRequestAttribution({ ...host, serverId: homeId, runtimeAccountId: ownerAccountId },
          sessionId, { actionRequestId: callerContext.actionRequestId,
            actionRequestAttributionV1: callerContext.actionRequestAttributionV1, sessionActionOrigin: callerContext.sessionActionOrigin,
          }, starter.accountId);
        if (!ownerAccountId || typeof actionRequestAttributionV1 === 'string') return invalidParams();
        const workAuthority = callerContext.causalPermissionAuthority == null ? undefined
          : SessionInputCausalPermissionAuthorityV1Schema.safeParse(callerContext.causalPermissionAuthority);
        if (workAuthority?.success === false) return invalidParams();
        const { modelId, modelSelection, teamCredentialModel } = selected.selection;
        const grant = callerContext.externalActionCredential?.grant;
        const callerInputConstraints = callerContext.callerInputConstraints
          ?? (grant ? { models: grant.models, permissionModes: grant.permissionModes } : undefined);
        appliedSessionSelection = selected.selection;
        // Make the inherited model visible to the existing Action grant check.
        input = callerInputConstraints
          ? { ...selected.input, modelId: modelId ?? undefined, modelSelection, teamCredentialModel }
          : selected.input;
        const origin = selected.launchOrigin;
        const personAtHost = callerContext.authority === 'present_user' && !callerContext.agentAuthoredContent
          && (!callerContext.actionCaller || callerContext.actionCaller.kind === 'host');
        // Keep the caller's authority and the Session owner's custody.
        const sessionOwnerCaller: RunInvocationContext = {
          surface: callerContext.surface, authority: callerContext.authority, actionCaller: callerContext.actionCaller,
          agentAuthoredContent: callerContext.agentAuthoredContent, contentFromAnotherPerson: callerContext.contentFromAnotherPerson,
          callerPermissionMode: callerContext.callerPermissionMode, callerInputConstraints,
          workspaceWrites: callerContext.workspaceWrites, sessionInputSource: callerContext.sessionInputSource,
          runtimeAccountId: ownerAccountId, defaultSessionId: sessionId, serverId: host.serverId,
          actionRequestAttributionV1, signal: callerContext.signal,
          [personRunStarterAccountId]: starter.accountId,
          causalPermissionAuthority: workAuthority
            ? narrowWorkAuthority(workAuthority.data, selected.ceiling)
            : { kind: 'admittedSessionInputV1', admittedPermissionCeiling: selected.ceiling },
          ...(personAtHost && origin && isExecutionRunDraftLaunchOriginV1(origin, sessionId)
            ? { executionRunLaunchOrigin: origin } : {}),
        };
        callerContext = sessionOwnerCaller;
      }
      // Qualify a protected runner's signed requester before their settings, Project
      // custody or approvals are read or written. The start consumes this result.
      let requesterQualification: RunRequesterQualification | undefined;
      if (actionId === EXECUTION_RUN_START_ACTION_ID_V1 && params.context.sessionId !== null
        && readRetainedVerifiedExternalActionRequester(callerContext?.callerInputAuthorization)) {
        const qualified = await qualifyAttachedRunRequester(params.context, params.context.sessionId, callerContext,
          params.context.attachedRequesterAuthorization ?? callerContext?.externalActionExecutionAuthorization);
        if ('ok' in qualified) return { ...qualified, details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
        requesterQualification = qualified;
      }
      const retainedRunId = input && typeof input === 'object' && 'runId' in input
        && typeof input.runId === 'string' ? input.runId.trim() : '';
      const startsRun = actionId === EXECUTION_RUN_START_ACTION_ID_V1
        || (actionId === EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1 && !retainedRunId);
      const { readProtectedRunSettings } = params.context;
      const sessionId = params.context.sessionId;
      const request = readRecord(input);
      const observesProtectedRun = isProtectedRunObservation(params.context, actionId)
        || (actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1 && request.resume !== true && hasProtectedObservationScope(params.context));
      // A protected Session's Stop and Cancel operate on the admitted Run record.
      const skipsRunSettings = observesProtectedRun || isProtectedRunStopOrCancel(params.context, actionId);
      const boundAgentCaller = isBoundAgentRunCaller(sessionId, callerContext);
      const stopsProtectedRun = boundAgentCaller && !observesProtectedRun && hasProtectedObservationScope(params.context)
        && findActionSpec(actionId)?.bindings?.rpcMethod === SESSION_RPC_METHODS.EXECUTION_RUN_STOP;
      if (boundAgentCaller && (observesProtectedRun || stopsProtectedRun)) {
        const cause = callerContext?.actionRequestAttributionV1;
        const requester = cause?.requester;
        // The turn names Home's identity; the verified Session stamp is stored under the local profile.
        const homeIdentity = params.context.readHomeServerIdentityId?.();
        const stamp = requester && homeIdentity && requester.serverId === homeIdentity
          && cause?.persona.serverId === homeIdentity && cause.persona.sessionId === sessionId
          ? await params.context.readRequesterWorkAttributionV1?.() : undefined;
        if (stamp && stamp.accountId === requester?.accountId) {
          callerContext = { ...callerContext, requesterWorkAttributionV1: stamp };
        } else if (stopsProtectedRun) {
          return executionRunNotFound();
        }
      }
      // The exact Review's admission carries its role and sign-in choices. Like an
      // admitted helper, it uses defaults for policy outside those choices.
      const admittedScopedReview = scopedReviewStart && admittedGuestStart;
      if (admittedScopedReview && callerContext?.externalActionExecutionAuthorization) {
        callerContext = { ...callerContext, requesterWorkAttributionV1: projectRpcRequesterWorkAttribution({
          callerInputAuthorization: callerContext.externalActionExecutionAuthorization,
        }) };
      }
      const reviewAuthorization = callerContext?.externalActionExecutionAuthorization;
      const continuedReview = reviewAuthorization && readRestrictedReviewTurnBindingV1(reviewAuthorization.binding);
      const carriedReviewStarter = callerContext?.admittedSessionRunStarter;
      const turn = continuedReview && readReviewRunRequestV1(actionId, request);
      if (reviewAuthorization && continuedReview && (!turn || turn.kind !== continuedReview.kind || !turn.runId
        || continuedReview.target.sessionId !== sessionId || carriedReviewStarter?.sessionId !== sessionId
        || carriedReviewStarter?.accountId !== reviewAuthorization.binding.accountId
        || reviewAuthorization.requesterHttpProjection?.admittedSessionId !== sessionId
        || !readRequesterReviewKey(reviewAuthorization)?.runSignIns)) {
        return { ok: false, errorCode: 'review_record_unavailable', error: 'review_record_unavailable' };
      }
      const freshReview = continuedReview ? reviewAuthorization : undefined;
      if (freshReview) {
        callerContext = { ...callerContext, requesterWorkAttributionV1: projectRpcRequesterWorkAttribution({
          callerInputAuthorization: freshReview,
        }) };
      }
      const keptReview = freshReview ? null : await readKeptGuestReview(host, params.manager, actionId, input, callerContext);
      if (keptReview && 'ok' in keptReview) return keptReview;
      const keptReviewAdmission = freshReview ?? keptReview?.authorization;
      const admittedReview = keptReviewAdmission ?? (admittedScopedReview ? reviewAuthorization : undefined);
      const reviewPromptBehavior = readRequesterReviewCodingPromptBehavior(admittedReview);
      let protectedSettings: RunInvocation['protectedSettings'] = admittedReview
        ? projectProtectedSessionRunSettings({
          settings: accountSettingsParse({}), settingsWithheld: true,
          ...(reviewPromptBehavior ? { startValues: { codingPromptBehaviorV1: reviewPromptBehavior } } : {}),
        })
        : undefined;
      let heldReviewRunKey: RunInvocation['heldReviewRunKey'];
      let heldStartEnvironment: RunInvocation['heldStartEnvironment'];
      const signedStart = callerContext?.callerInputAuthorization?.binding;
      const encryptedGuestRun = signedStart !== undefined && startsEncryptedForeignRunV1(signedStart);
      const handoverCaller = withoutSessionOwnerReceipt(params.context.sessionId, callerContext);
      // The daemon may reach the guest's Session with an automation ceiling on its local RPC.
      // The signed start it admitted has its own request ID and private file.
      const resumesKeptRun = isKeptRunContinuationActionIdV1(actionId) && request.resume === true;
      const admittedLocalStart = handoverCaller?.bypassApprovals === true
        && isPresentUserHostInvocation({ ...handoverCaller, authority: 'present_user' });
      if (params.context.sessionId !== null && handoverCaller?.actionRequestId && !handoverCaller.agentAuthoredContent
        && (admittedGuestStart || admittedLocalStart || isPresentUserHostInvocation(handoverCaller) || isHomeAdmittedPresentUserHostInvocation(handoverCaller, actionId))
        && (actionId === EXECUTION_RUN_START_ACTION_ID_V1 || resumesKeptRun || readReviewRunRequestV1(actionId, request))) {
        const handover = await takeRunStartHandoverForSession(handoverCaller.actionRequestId);
        heldReviewRunKey = handover?.review;
        heldStartEnvironment = handover?.startEnvironment;
      } else if (params.context.sessionId === null && resumesKeptRun && retainedRunId
        && handoverCaller && !handoverCaller.agentAuthoredContent
        && isHomeAdmittedPresentUserHostInvocation(handoverCaller, actionId)) {
        const requester = readRequesterAccountActionTransportContext(handoverCaller.externalActionExecutionAuthorization
          ?? handoverCaller.callerInputAuthorization);
        const environments = requester?.runSignIns?.startEnvironments;
        if (Array.isArray(environments) && environments.length === 1) heldStartEnvironment = environments[0];
      }
      const localStarter = handoverCaller?.admittedSessionRunStarter;
      const continuesWithKeptChoices = actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1
        && resumesKeptRun && (heldStartEnvironment !== undefined
          || admittedLocalStart && hasProtectedObservationScope(params.context)
          && localStarter && localStarter.sessionId === sessionId && localStarter.accountId === params.context.runtimeAccountId);
      const readsProtectedSettings = !admittedScopedReview && !keptReviewAdmission && !skipsRunSettings && !continuesWithKeptChoices && !brokeredSessionRequesterAccountId && readProtectedRunSettings !== undefined
        && (ACTION_ID_FAMILIES_V1.execution_run_control as readonly string[]).includes(actionId);
      if (readsProtectedSettings || encryptedGuestRun || admittedRestrictedStart || admittedScopedReview) {
        try {
          if (readsProtectedSettings) protectedSettings = await readProtectedRunSettings(callerContext);
          else if (admittedRestrictedStart) protectedSettings = await params.context.readGuestHelperRunSettings?.(restrictedStart, callerContext?.signal);
          if (admittedRestrictedStart && !protectedSettings?.settingsWithheld) {
            throw new PluginError({ code: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, message: 'Requester Run settings are unavailable' });
          }
          if (protectedSettings?.settingsWithheld || encryptedGuestRun) {
            const start = actionId === EXECUTION_RUN_START_ACTION_ID_V1 ? request
              : actionId === EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1 && !request.runId ? readRecord(request.start) : null;
            const newReview = start?.intent === 'review' && resolveReviewExecutionRunIntentInput(start.intentInput).kind !== 'review_follow_up';
            const rolesLeftOut = protectedSettings?.rolesLeftOut;
            // A background Review writes with the Discussion key its own request brought.
            const bringsReviewKey = admittedScopedReview || (!readsProtectedSettings
              && readRequesterAccountActionContext(callerContext?.callerInputAuthorization)?.reviewRunKey !== undefined);
            if (newReview && !rolesLeftOut && !bringsReviewKey && !heldReviewRunKey) {
              throw createRequesterSettingsUnavailableError('requester_account_settings', REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1);
            }
            const roleId = start?.roleId ?? (newReview ? resolveExecutionRunImplicitRoleIdV1('review') : undefined);
            const leftOut = rolesLeftOut?.find(entry => entry.roleId === roleId);
            if (leftOut) throw createActionExecuteFailureError(createRoleLeftOutFailureV1(leftOut));
          }
        } catch (error) {
          const typed = parseActionExecuteFailure(error);
          const failure = carryActionFailureDiagnostic(typed ?? (isPluginError(error)
            ? { ok: false as const, error: error.message, errorCode: error.code }
            : executionRunSetupFailure(error)), error);
          return startsRun || isAgentStartActionV1(actionId)
            ? { ...failure, details: withExecutionRunStartFailureDetails(typed?.details, 'noRunCreated') }
            : failure;
        }
      }
      const createsRun = startsRun
        || (actionId === 'execution.run.action' && input && typeof input === 'object'
          && 'actionId' in input && typeof input.actionId === 'string'
          && isReviewRunStartActionIdV1(input.actionId));
      const startsWork = createsRun || isAgentStartActionV1(actionId);
      // While Home is away, a start decided here is refused and another change, such as continuing a Run, needs at least
      // a stored copy of the choices. What the host already decided, reading and stopping go on.
      const allowCacheFallback = !needsKnownAccountSettings(actionId, callerContext) || (startsWork ? false : 'stored' as const);
      // Account governance precedes Project custody/preparation. A disabled
      // Action must still report its own policy result without a launch context.
      try {
        if (!skipsRunSettings && !continuesWithKeptChoices && !protectedSettings && !brokeredSessionRequesterAccountId) {
          await params.context.resolveAccountSettings?.(actionId, { allowCacheFallback });
        }
      } catch (error) {
        if (!startsWork) {
          const refusal = parseActionExecuteFailure(error);
          if (refusal) return refusal;
          throw error;
        }
        return {
          ...executionRunSetupFailure(error),
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated',
            readUnexpectedActionErrorDiagnosticV1(error).errorClass),
        };
      }
      // The settings just read, or the protected snapshot, supply Action governance and native launch.
      if (sessionStarter && callerContext) {
        callerContext = { ...callerContext, admittedSessionRunStarter: sessionStarter };
      }
      let context: RpcActionExecutorContext & RunInvocationContext = skipsRunSettings
        ? callerContext ?? {}
        : withHostActionsSettings(actionsSettingsProvider, callerContext ?? {}, {
          protectedSettings, requesterQualification, heldReviewRunKey, heldStartEnvironment, appliedSessionSelection, admittedGuestStart, brokeredSessionRequesterAccountId,
          admittedRestrictedStart: admittedRestrictedStart ? restrictedStart : undefined,
          admittedScopedReviewAccountId: admittedScopedReview ? starter.accountId : undefined,
          keptReviewAdmission,
          admittedSessionRunWorkKey: admittedGuestStart || sessionStarter ? callerContext?.admittedSessionRunStarter?.guestWorkKey : undefined,
        });
      const executor = context.actionAutomationPort
        ? createActionExecutor({ ...deps, actionAutomations: context.actionAutomationPort }) : defaultExecutor;
      if (await deps.isActionEnabled?.(actionId, context ?? {}) === false) return await executor.execute(actionId, input, context);
      const detachedRunAction = params.context.sessionId === null && actionId.startsWith('execution.run.');
      const requesterServerId = context?.serverId ?? params.context.serverId;
      // This computer's own daemon hands a detached request over with its admitted Action, as a start reads it.
      const localRequester = detachedRunAction
        ? readRequesterAccountActionContext(context?.externalActionExecutionAuthorization) : null;
      const requesterAttribution = projectRpcRequesterWorkAttribution(context, requesterServerId)
        ?? (localRequester ? projectRpcRequesterWorkAttribution({ callerInputAuthorization: localRequester.authorization },
          requesterServerId) : undefined);
      // Get admits the exact Run in its read owner, then uses that record for the response.
      if (detachedRunAction && retainedRunId && actionId !== EXECUTION_RUN_GET_ACTION_ID_V1) {
        try {
          if (!await params.manager.getForRequest(retainedRunId, null, requesterAttribution, {
            scopedWorkProof: readDetachedWorkProof(null, context, retainedRunId),
          })) return executionRunNotFound();
        } catch (error) {
          const refusal = parseActionExecuteFailure(error);
          if (refusal) return refusal;
          throw error;
        }
      }
      if (detachedRunAction && requesterAttribution && context) {
        // Derive once from admitted ingress for both start stamping and list selection.
        context = { ...context, requesterWorkAttributionV1: requesterAttribution };
      }
      // An ordinary detached Send can reopen an idle retained Run.
      const mayReopenRun = (detachedRunAction && actionId === EXECUTION_RUN_SEND_ACTION_ID_V1)
        || resumesKeptRun || (actionId === EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1 && request.resume === true);
      const projectSetupOperation = !params.context.projectSetupOperation && context?.signal && context.operationProgress
        && context.operationOwnerUpdate && context.operationAcceptance ? {
          signal: context.signal, actionRequestId: context.actionRequestId ?? undefined, operationProgress: context.operationProgress,
          operationOwnerUpdate: context.operationOwnerUpdate, operationAcceptance: context.operationAcceptance,
          ...(context.operationCancellation ? { operationCancellation: context.operationCancellation } : {}),
          ...(context.operationReview ? { operationReview: context.operationReview } : {}),
        } : undefined;
      if ((createsRun || mayReopenRun) && (params.context.resolveProjectLaunchContext || projectSetupOperation)) {
        const launchContext = await params.context.resolveProjectLaunchContext?.(callerContext ? context : { surface: 'rpc' });
        const projectLaunchContext = launchContext && context ? { ...launchContext, setupAutostart: {
          parent: { actionId, input: projectNativeJsonValueForTransport(input) as Record<string, JsonValue> },
          // This exact executor admits the containing Run before native setup
          // consumes the retained child port. It is never serialized with a Run.
          context: { ...context, executeHostReviewedChildAction: context.executeHostReviewedChildAction
            ?? ((childId, childInput, childContext) => executor.execute(childId, childInput, childContext)) },
        } } satisfies ExecutionRunProjectLaunchContext : launchContext;
        if (createsRun && params.context.resolveProjectLaunchContext && !projectLaunchContext) return { ok: false, errorCode: 'project_requester_credentials_unavailable',
          error: 'Project launch requester custody is unavailable', details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
        context = { ...context, [runInvocation]: {
          ...readRunInvocation(context), projectLaunchContext: projectLaunchContext ?? undefined, projectSetupOperation,
        } };
      }
      const hostRoleStart = context?.authority === 'present_user'
        || context?.authority === 'account_automation'
          && (context.actionCaller?.kind === 'host' || context.actionCaller?.kind === 'plugin'
            || context.surface === 'rpc' && !context.actionCaller);
      const runStartInput = !startsRun ? undefined
        : actionId === EXECUTION_RUN_START_ACTION_ID_V1 ? readRecord(input) : readRecord(readRecord(input).start);
      const bringsScopedReviewer = admittedScopedReview && runStartInput?.roleId === resolveExecutionRunImplicitRoleIdV1('review')
        && readRequesterReviewRoles(context.externalActionExecutionAuthorization) !== undefined;
      if (hostRoleStart && !bringsScopedReviewer && !context.startedCrewRunRow && (runStartInput || isAgentStartActionV1(actionId) && isRecord(input))) {
        const prepared = await prepareRoleStartContext(context, runStartInput ?? readRecord(input), params.context.resolveAgentStartContext);
        if (!prepared.ok) return prepared;
        context = prepared.context;
      }
      if (startsRun && params.context.sessionId !== null) {
        const sessionId = params.context.sessionId;
        const localOwner = brokeredSessionRequesterAccountId !== undefined || isPresentSessionOwnerRunRequest(params.context, context);
        const admittedOwnerAccountId = params.context.runtimeAccountId;
        const carriedContext = withoutSessionOwnerReceipt(sessionId, context) ?? context;
        const localStarter = context.admittedSessionRunStarter;
        const carriedAccountId = localStarter?.sessionId === sessionId ? localStarter.accountId
          : isHomeAdmittedPresentUserHostInvocation(carriedContext, actionId)
            ? readAdmittedActionRequesterAccountId(carriedContext) : undefined;
        const carriedOwner = admittedOwnerAccountId !== undefined && carriedAccountId === admittedOwnerAccountId
          && !context.actionRequestAttributionV1;
        if ((localOwner || carriedOwner) && !context.agentAuthoredContent
          && resolveExecutionRunScope(input, context) === sessionId) {
          const origin = ExecutionRunAuthoredLaunchOriginSchema.safeParse(runStartInput?.launchOrigin);
          const accountId = brokeredSessionRequesterAccountId
            ?? (carriedOwner ? admittedOwnerAccountId : context.machineAdmission?.actorAccountId ?? admittedOwnerAccountId);
          context = {
            ...context,
            ...(accountId ? { [personRunStarterAccountId]: accountId } : {}),
            ...(!context.executionRunLaunchOrigin && origin.success && isExecutionRunDraftLaunchOriginV1(origin.data, sessionId)
              ? { executionRunLaunchOrigin: origin.data } : {}),
          };
        }
      }
      return await executor.execute(actionId, input, context);
    },
  };
}
