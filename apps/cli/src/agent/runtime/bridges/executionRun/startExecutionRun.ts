import { resolveWorkspaceWritesV1, type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { PrepareExecutionRunWorkspaceTarget, SavedDelegatedRunTask } from './executionRunTypes';
import { readOpenedLaunchProfileRevisionV1 } from '@happier-dev/protocol/profiles/launchProfileRevisionV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createSessionStartFolderMissingFailure } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { ensureSessionDirectory } from '@/daemon/startup/ensureSessionDirectory';
import { DEFAULT_TELL_LEAD_WHEN_QUIET_AFTER_MS } from '@/agent/runtime/session/activity/helperQuietDeadline';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { createRequesterSettingsUnavailableError, createRequesterSettingsUnavailableFailure, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { SavedSecretOperationAdmissionError } from '@/settings/secrets/savedSecretCatalogRead';
import { LaunchSecretReferenceOverlayError } from '@/settings/secrets/secretReferenceOverlay';
import { createRoleLeftOutFailureV1 } from '@happier-dev/protocol/prompts/roles/roleLeftOutV1';
import { readRequesterRoleOverridesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { createExecutionRunHeldChildJobs } from '@/agent/executionRuns/controllers/heldChildJobs';
import type { NotifyExecutionRunPublicStateUpdate } from './publicState';
import { isSessionModelRefSourceBound, type PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { randomUUID } from 'node:crypto';
import { isFromAnotherPersonV1, materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { isOriginalExternalActionCustody } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { isApiTokenGrantRestrictedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { readExecutionRunStartLimits } from './rolePolicy';
import { toVoiceAgentStartError } from '@/agent/voice/agent/voiceAgentStartError';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';

import type { SessionId } from '@/agent/core/AgentMessage';
import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import {
  resolveExecutionRunIntentProfile,
  resolveExecutionRunIntentProfileFromCatalog,
  type ExecutionRunProfileContributionCatalog,
} from '@/agent/executionRuns/profiles/intentRegistry';
import {
  type ExecutionRunStructuredMeta,
} from '@/agent/executionRuns/profiles/ExecutionRunIntentProfile';
import { REVIEW_SCM_SCOPE_INPUT_KEY } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewScmScopeV1Schema } from '@happier-dev/protocol/reviews/scope';
import { EXECUTION_RUN_TITLE_MAX_LENGTH, ExecutionRunVoiceAgentIntentInputV1Schema, readExecutionRunBackgroundTaskIdV1, readExecutionRunOwnTaskIdV1 } from '@happier-dev/protocol/execution/runs/startRequest';
import { resolveScmPullRequestReviewScope } from '@happier-dev/protocol/reviews/scmPullRequestScope';
import type { AcpConfigOptionOverridesV1, BackendTargetRefV1, ConnectedServiceBindingsV2, ExecutionRunResultContractV1, SessionInputAdmissionResultV1, SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol';
import { logger } from '@/ui/logger';
import { withExecutionRunStartFailureDetails, projectExecutionRunChildChoiceV1 } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { projectExecutionRunRequestedConfiguration, projectExecutionRunResolvedSelection } from '@happier-dev/protocol/execution/runs/requestedConfiguration';
import { PROVIDER_REASONING_EFFORT_OPTION_ID, RUN_CARRIED_PROVIDER_EFFORT_AT } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { resolveExecutionRunNotifyParentDefaultV1 } from '@happier-dev/protocol/execution/runs/executionRunNotifyParentDefaultV1';
import { SECOND_OPINION_RESULT_SCHEMA_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import type { AccountRoleOverridesReadV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { readSessionBotSettingsV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { decidePickedReviewToolWritesV1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { readAgentExecutionRunCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { ReviewFollowUpIntentInputSchema } from '@/agent/reviews/followUp/reviewFollowUpIntentInput';
import { bindAdmittedReviewRunPorts, bindRequesterReviewRunPorts, createReviewRunCustodyRefusal } from '@/agent/executionRuns/profiles/review/reviewComments';
import { readClaimedWorkflowBootstrap } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { projectRequesterReviewArtifactKey } from '@/api/artifacts/accountArtifactStore';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { isScopedDetachedRunAuthorization } from './requesterScope';
import { readRequesterAccountActionContext, readRequesterReviewKey, readRequesterReviewRoles, readRunRequesterAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { RunStartEnvironmentV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { projectUsageLimitRecoveryAdmissionV1, resolveLeveledSettingV1, USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID,
  type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import { admitAgentAccountSettings, createAgentPluginAccountSettingsReader } from '@/session/creation/admitAgentAccountSettings';
import { createRequesterPluginSettingsSource } from '@/daemon/sessionEncryption/requesterPluginSettings';
import { readAdmittedHelperQuietInterval, unreadRunManagedDefaults } from './resolveHelperQuietInterval';
import { readExecutionRunPresets } from './runtime/presetEnvironment';
import type { AccountSettingsSnapshotResolver, ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { prepareActiveAccountRoleOverrides } from '@/settings/prompts/hydratePromptLibraryCatalog';
import { demandAdmittedRoleOverrides } from '@/session/roles/admittedRoleOverrides';
import { resolveEffectiveCodingPromptPlan } from '@/agent/prompting/coding/resolveEffectiveCodingPrompt';
import { resolveCliPromptStackSystemAppendBlocks } from '@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks';
import { resolveAgentToolsDelivery } from '@/agent/tools/happierTools/runtime/resolveAgentToolsDelivery';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { readAgentContributionDisplayTitle } from '@/agent/catalog/agentDisplayTitle';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import { prepareSessionMemoryInheritance } from '@/agent/prompting/coding/sessionPromptStack';
import { readWorktreeChangeFingerprint } from '@/scm/readWorktreeChangeFingerprint';
import { runScmCommand } from '@/scm/runtime';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { runWithScmExecutionRunAccountScope } from './profileStart';
import { readScmComparisonOperations, runWithScmComparisonOperations } from '@/scm/comparisons/comparisonOperations';
import { createMemberScmComparisonOperations } from '@/scm/rpc/memberScmComparison';
import type { ExecutionRunHostRuntime } from './executionRunHostRuntime';
import type { RegisterExecutionRunOccurrence } from './runOccurrenceWitness';
import { readExecutionRunWorkAuthority } from './takeExecutionRunInput';
import { projectExecutionRunInputTurn } from './runOccurrenceWitness';
import type {
  ExecutionRunManagerStartParams,
  ExecutionRunStartResult,
  ExecutionRunState,
  AttachRetainedRunSessionInput,
} from './executionRunTypes';
import type {
  ExecutionRunBackendController,
  ExecutionRunController,
  ExecutionRunVoiceAgentController,
} from '@/agent/executionRuns/controllers/types';
import { readBackendResumableRuntimeId } from '@/agent/executionRuns/controllers/types';
import {
  appendExecutionRunControllerHostBarrier,
  failureSignal,
} from '@/agent/executionRuns/controllers/failureSignal';
import { VoiceAgentError, type VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import type { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { writeExecutionRunActivityMarker, type ExecutionRunActivityMarkerOptions } from './activityMarkers';
import type { ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { createStreamedTranscriptWriter, type StreamedTranscriptWriterSession } from '@/api/session/streamedTranscriptWriter';
import { createExecutionRunControllerMessageHandler } from './messages/sessionStateEmission';
import { publishExecutionRunTurn } from './publishExecutionRunTurn';
import { createExecutionRunSidechainStreamText, resolveExecutionRunPageOutput } from './sidechainStreamText';
import {
  areExecutionRunBackendTargetsEqual,
  readExecutionRunAgentDefinition,
  resolveExecutionRunRuntimeBackendId,
  resolveExecutionRunRuntimeBackendTarget,
  supportsExecutionRunNativeFunctionTools,
} from './backendTargets';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { evaluateOrganizationPolicyLaunchCeiling } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { configuration } from '@/configuration';
import { describeInvalidOrganizationPolicy } from '@/configuration/organizationPolicy';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { deriveExecutionRunIdFromActionRequestId, formatExecutionRunTranscriptCallId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { resolveExecutionRunImplicitRoleIdV1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import type { ExecutionRunPermissionRequestStoreProvider } from './executionRunPermissionResponseTarget';
import { resolveExecutionRunRuntimeSettings } from './runtimeSettings';
import { executionRunPermissionIntentV1 as permissionMode } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { resolveExecutionRunInputAuthority } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { ReadDetachedExecutionRunTranscriptPublisher, ExecutionRunTranscriptPublisher } from './executionRunTranscriptPublisher';
import { buildExecutionRunTranscriptCall, shouldPublishExecutionRunTranscriptMarker } from './executionRunTranscriptPublisher';
import { isExecutionRunControllerCurrent, settleExecutionRunController } from './settleExecutionRunController';
import { createExactTurnUsageAccumulator } from '@/usage/exactTurnUsage';
import { usesExecutionRunProviderModel, readExecutionRunOfferedModel, readExecutionRunSelectedModelStructuredOutputSupport } from './structuredOutputAdmission';
import { executionRunChildSelectionParentRead, isExecutionRunNativeAutomaticModelSelection, readExecutionRunParentChoiceModel, resolveExecutionRunAgentDefaultSelection, resolveExecutionRunChildSelection, type ExecutionRunAppliedParentSelection, type ExecutionRunAppliedParentSelectionReader, type ResolvedExecutionRunChildSelection } from './runtime/openInputs';
import { createExecutionRunCodedError, EXECUTION_RUN_ACCOUNTS_CHANGED, projectExecutionRunError, readExecutionRunErrorMessage } from './errors';
import { describeUnknownToolListActions } from '@/agent/permissions/toolListActions';
import { resolveExecutionRunInitialInputLocalId } from './initialInput';
import { readChosenTeamCredentialModel } from './resolveExecutionRunResumeBackendOptions';
import type { ExecutionRunNativeOperation } from '@/daemon/agentRuntime/executionRunNativeOperation';
import { sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';

type SendAcp = ExecutionRunTranscriptPublisher;

type FinishRunNext = Omit<
  ExecutionRunState,
  | 'runId'
  | 'callId'
  | 'sidechainId'
    | 'sessionId'
    | 'depth'
    | 'intent'
    | 'profileId'
    | 'backendTarget'
  | 'backendId'
  | 'instructions'
  | 'permissionMode'
  | 'retentionPolicy'
  | 'runClass'
  | 'ioMode'
  | 'startedAtMs'
  | 'resumeHandle'
> & {
  status: ExecutionRunState['status'];
  finishedAtMs: number;
};

type FinishRun = (
  runId: string,
  next: FinishRunNext,
  toolResult: { output: any; isError?: boolean; meta?: Record<string, unknown> },
  structuredMeta?: ExecutionRunStructuredMeta,
) => Promise<void>;

function normalizeVoiceAgentModelId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed === 'default' ? '' : trimmed;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function markExecutionRunStartFailure<T>(
  error: T,
  runCreation: 'noRunCreated',
): T {
  if (error && typeof error === 'object') {
    const currentDetails = (error as { details?: unknown }).details;
    Object.assign(error, {
      details: withExecutionRunStartFailureDetails(currentDetails, runCreation),
    });
  }
  return error;
}

function executionRunNotAllowed(message: string): Error & { code: string; details: unknown } {
  return markExecutionRunStartFailure(Object.assign(new Error(message), {
    code: 'execution_run_not_allowed',
    details: undefined as unknown,
  }), 'noRunCreated');
}

/** A Run starts an Agent process, so it takes the same Machine launch decision as a Session launch. */
function admitExecutionRunMachinePolicy(params: StartExecutionRunArgs['params']): void {
  const target = resolveExecutionRunRuntimeBackendTarget(params.backendTarget);
  const agentId = target?.kind === 'builtInAgent' ? target.agentId : null;
  const decision = evaluateOrganizationPolicyLaunchCeiling(configuration.organizationPolicy,
    agentId ? { matchesRoutingId: configured => areSameAgentRoutingIdentity(agentId, configured) } : null,
    permissionMode(params.permissionMode));
  if (decision.ok) return;
  throw markExecutionRunStartFailure(Object.assign(new Error(decision.issueCode
    ? describeInvalidOrganizationPolicy(decision.path, decision.issueCode)
    : `Machine policy refused this Run at ${decision.path}.`), { code: decision.code, policyPath: decision.path }), 'noRunCreated');
}

export { deriveExecutionRunIdFromActionRequestId };

function projectRunStartReceipt(
  run: Pick<ExecutionRunState, 'runId' | 'callId' | 'sidechainId' | 'startContentOmissions' | 'signIn'>,
): Pick<ExecutionRunStartResult, 'runId' | 'callId' | 'sidechainId' | 'startContentOmissions' | 'signIn'> {
  const { runId, callId, sidechainId, startContentOmissions, signIn } = run;
  return { runId, callId, sidechainId, ...(startContentOmissions ? { startContentOmissions } : {}), ...(signIn ? { signIn } : {}) };
}

export function projectExistingExecutionRunStartResult(run: ExecutionRunState): ExecutionRunStartResult {
  if (run.intent === 'voice_agent' && run.status === 'failed' && run.error) {
    throw new VoiceAgentError(run.error.code, run.error.message ?? run.error.code, run.error.uxDiagnostic, run.error.details);
  }
  const requestedConfiguration = projectExecutionRunRequestedConfiguration({
    modelId: run.launch?.teamCredentialModel?.modelId
      ?? run.launch?.modelSelection?.modelId
      ?? run.launch?.modelId,
    sessionConfigOptionOverrides: run.launch?.sessionConfigOptionOverrides,
    effortOptionId: run.effortOptionId,
  });
  return {
    ...projectRunStartReceipt(run),
    ...(run.launch?.workspace ? { workspace: run.launch.workspace } : {}),
    ...(run.launch?.quietReport ? { quietReport: run.launch.quietReport } : {}),
    ...(run.actionInvocation ? { actionInvocation: run.actionInvocation } : {}),
    ...(requestedConfiguration ? { requestedConfiguration } : {}),
    ...(run.launch?.selectionSource ? { resolvedSelection: projectExecutionRunResolvedSelection({
      source: run.launch.selectionSource,
      modelId: run.launch.modelId,
      modelSelection: run.launch.modelSelection,
      ...readChosenTeamCredentialModel(run.launch),
      connectedServices: run.launch.connectedServicesSelection,
    }) } : {}),
  };
}

function resolveRetainedLaunchOrigin({ launchOrigin, startedCrewRow, sessionId }: ExecutionRunManagerStartParams) {
  return startedCrewRow && sessionId !== null
    ? { ...(launchOrigin?.kind === 'session' ? launchOrigin : { kind: 'session' as const, sessionId }),
      crewRowId: startedCrewRow.rowId }
    : launchOrigin;
}

function receivesAttachedHelperQuietReport(params: ExecutionRunManagerStartParams, origin: ReturnType<typeof resolveRetainedLaunchOrigin>) {
  return params.sessionId !== null && params.intent !== 'side_question'
    && (params.workerUpdateParentRunId || (origin?.kind === 'session' && origin.sessionId === params.sessionId));
}

/** The start's own choice, or the default for a start that does not say. */
export function resolveExecutionRunNotifyParent(params: ExecutionRunManagerStartParams): boolean {
  if (params.notifyParentOnCompletion !== undefined) return params.notifyParentOnCompletion;
  if (params.workerUpdateParentRunId) return true;
  const origin = resolveRetainedLaunchOrigin(params);
  return resolveExecutionRunNotifyParentDefaultV1({
    runClass: params.runClass,
    accountDefault: params.accountSettings?.executionRunsNotifyParentOnCompletionDefault === true,
    launchedBySession: origin?.kind === 'session' && origin.sessionId === params.sessionId,
  });
}

function assertPreparedReviewRunStartAllowed(params: ExecutionRunManagerStartParams): void {
  if (params.intent !== 'review') return;
  const intentInput = readRecord(params.intentInput);

  // Selected subjects must remain scoped even when the caller supplies prose.
  const pullRequest = resolveScmPullRequestReviewScope(intentInput);
  if (pullRequest.status === 'scope_malformed') {
    throw executionRunNotAllowed(
      'The selected pull request review scope is unreadable, so this review cannot be scoped to that pull request.',
    );
  }

  const parsedScope = ReviewScmScopeV1Schema.safeParse(intentInput?.[REVIEW_SCM_SCOPE_INPUT_KEY]);
  if (!parsedScope.success || parsedScope.data.status !== 'unsupported') return;
  const selectedSubject = intentInput?.scope === 'repository'
    || intentInput?.comparisonId !== undefined || intentInput?.selectedPaths !== undefined
    || intentInput?.selectedFiles !== undefined || pullRequest.status === 'scope_present';
  if (!selectedSubject && (params.instructions ?? '').trim().length > 0) return;

  const diagnosticMessage = parsedScope.data.diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message
    ?? parsedScope.data.diagnostics[0]?.message
    ?? 'Review scope is unsupported for this session.';
  throw executionRunNotAllowed(diagnosticMessage);
}

type ExecuteBoundedRun = (args: {
  runId: string;
  callId: string;
  sidechainId: string;
  startedAtMs: number;
  params: ExecutionRunManagerStartParams;
}) => Promise<void>;

/** Caller lifetime, role resolution and prompt credentials belong to host composition only,
 * outside the request passed to a profile hook or backend. */
export function omitExecutionRunRoleCompositionContext(
  params: ExecutionRunManagerStartParams,
): Omit<ExecutionRunManagerStartParams,
  'guestWorkKey' | 'attachedReviewUsesRunSignIns' | 'signal' | 'resolvedRole' | 'workflowRolePrompt' | 'roleSessionMetadata' | 'promptCredentials' | 'requesterWorkAttributionV1' | 'admittedAccountId' | 'admittedWithoutAccount' | 'nativeRequester' | 'retainedProjectContext' | 'prepareAgentAccountSettings' | 'agentAccountSettings'> {
  const {
    guestWorkKey: _guestWorkKey,
    attachedReviewUsesRunSignIns: _attachedReviewUsesRunSignIns,
    signal: _signal,
    resolvedRole: _resolvedRole,
    workflowRolePrompt: _workflowRolePrompt,
    roleSessionMetadata: _roleSessionMetadata,
    promptCredentials: _promptCredentials,
    reviewNarration: _reviewNarration,
    requesterWorkAttributionV1: _requesterWorkAttributionV1,
    admittedAccountId: _admittedAccountId,
    admittedWithoutAccount: _admittedWithoutAccount,
    nativeRequester: _nativeRequester,
    retainedProjectContext: _retainedProjectContext,
    prepareAgentAccountSettings: _prepareAgentAccountSettings,
    agentAccountSettings: _agentAccountSettings,
    ...startParams
  } = params;
  return startParams;
}

async function retireProvisionedRuntimeWithoutDispatch(params: Readonly<{
  runId: string;
  runtimeId: string;
  controller: ExecutionRunBackendController;
  controllers: Map<string, ExecutionRunController>;
}>): Promise<boolean> {
  if (isExecutionRunControllerCurrent(params)) {
    return false;
  }
  try {
    await params.controller.backend.cancel(params.runtimeId);
  } catch {
    // best effort
  }
  await settleExecutionRunController({
    runId: params.runId,
    controller: params.controller,
    controllers: params.controllers,
  });
  return true;
}

type StartExecutionRunArgs = Readonly<{
  directLeadSessionCaller?: true;
  params: ExecutionRunManagerStartParams;
  hostWorkingDirectory?: string;
  nativeStart?: Readonly<{
    identity: ReturnType<typeof resolveExecutionRunStartIdentity>;
    operation: Promise<ExecutionRunNativeOperation | undefined>;
  }>;
  prepareWorkspaceTarget?: PrepareExecutionRunWorkspaceTarget;
  loadAttachedManagedDefaults?: (
    params: ExecutionRunManagerStartParams,
    operation: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1 | undefined,
    snapshot: Awaited<ReturnType<AccountSettingsSnapshotResolver>> | undefined,
    isLeadAccount: boolean,
  ) => Promise<ManagedSessionDefaultsContext>;
  broughtPreset?: RunStartEnvironmentV1['launchProfile'];
  detachedUsageLimitRecoveryContext?: ManagedSessionDefaultsContext;
  admitsAttachedUsageLimitRecovery?: boolean;
  broughtStartContent?: ExecutionRunState['broughtStartContent'];
  startContentOmissions?: ExecutionRunState['startContentOmissions'];
  startEnvironment?: NonNullable<ExecutionRunState['launch']>['startEnvironment'];
  /** Original start request, before the profile prepares prompts and account routes. */
  authoredInstructions?: string;
  authoredWorkingFolder?: true;
  authoredConnectedServiceIds?: readonly string[];
  /** Account of this Run host's captured Session or Machine settings reader. */
  runtimeAccountId?: string;
  /** The Account's owner asked for this start themselves, so they picked its Agent; an Agent's or token's start never sets it. */
  requestedByOwner?: boolean;
  /** Final prompt sizing uses this exact registered runtime's prepared context. */
  finalizeStartParamsForRuntime?: (
    params: ExecutionRunManagerStartParams,
    prepareRuntime: () => ExecutionRunHostRuntime,
    runId: string,
  ) => Promise<ExecutionRunManagerStartParams>;
  /** The host's captured Account authority; never fall back to ambient state when supplied. */
  resolveAccountSettingsSnapshot?: AccountSettingsSnapshotResolver;
  /** Host-private scope and opened-parent reader; never an authored Run input. */
  childSelectionContext?: Readonly<{
    lifecycle: 'attached' | 'independent';
    readAppliedParentSelection?: ExecutionRunAppliedParentSelectionReader;
    resolvedSelection?: ResolvedExecutionRunChildSelection;
  }>;
  profileCatalog?: ExecutionRunProfileContributionCatalog;
  contributions?: Pick<
    ResolvedContributionRegistry,
    'agentDefinitionsById'
  > & Partial<Pick<ResolvedContributionRegistry, 'providersByContributionKey' | 'settings'>>;
  parentProvider: ACPProvider;
  sendAcp: SendAcp;
  streamedTranscriptSession: StreamedTranscriptWriterSession | null;
  /** Current daemon admission, evaluated in the Run's actual host process. */
  admitStart?: (runId: string) => Promise<ExternalActionExecutionAuthorizationV1 | void>;
  onUncreatedRunStartEnded?: (runId: string) => void;
  /** Save a required Task and bind it to this attempt before opening the Run. */
  saveAndTakeTask?: (runId: string) => Promise<void | SavedDelegatedRunTask>;
  /** Restore a request-bound identity before its existing-Run lookup. */
  recoverRetainedRun?: (runId: string) => Promise<void>;
  createRuntime: (opts: {
    runId?: string;
    controllerOccurrenceId?: string;
    backgroundTaskDirect?: true | 'voice_auto';
    callId?: string;
    sidechainId?: string;
    getPermissionRequestStore?: ExecutionRunPermissionRequestStoreProvider;
    backendId: string;
    backendTarget?: BackendTargetRefV1;
    runnerAgentTarget?: import('@happier-dev/protocol').AgentExecutionTargetV1;
    permissionMode: string;
    workspaceWrites?: RoleWorkspaceWritesV1;
    workflowTriggerAsk?: true;
    causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
    actionRequestAttributionV1?: import('@happier-dev/protocol/actions/actionRequestAttributionV1').ActionRequestAttributionV1;
    modelId?: string;
    modelSelection?: PersonalSessionModelRef;
    modelSelectionSource?: ResolvedExecutionRunChildSelection['modelSelectionSource'];
    teamCredentialModel?: import('@happier-dev/protocol').TeamCredentialProviderModelSelectionV1;
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
    secretReferenceOverlay?: import('@happier-dev/protocol').SecretReferenceOverlayV1;
    secretReferenceEnvironment?: Readonly<Record<string, string>>;
    accountSettings?: Readonly<Record<string, unknown>> | null;
    connectedServices?: ConnectedServiceBindingsV2 | null;
    providerConnectedServices?: ConnectedServiceBindingsV2;
    connectedServicesDefaultServiceIds?: readonly string[];
    projectContext?: import('@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1').ProjectSessionDefaultsContextSelectionV1;
    start?: ExecutionRunBackendStartContext;
  }) => ExecutionRunHostRuntime;
  /** Resolve the value-free overlay before this owner publishes a Run. */
  admitSecretReferenceOverlay?: (requester: Readonly<{
    foreign: boolean;
    operation?: SavedSecretOperationContextV1;
    /** The Account read the references needed, so the start doesn't read the same Account again. */
    onAccountSnapshot: (snapshot: ActiveAccountSettingsSnapshot) => void;
  }>) => Promise<Readonly<Record<string, string>>>;
  getNowMs: () => number;
  budgetRegistry: ExecutionBudgetRegistry | null;
  getPermissionRequestStore?: ExecutionRunPermissionRequestStoreProvider | null;
  runs: Map<string, ExecutionRunState>;
  controllers: Map<string, ExecutionRunController>;
  enqueueMarkerWrite: (runId: string, write: () => Promise<void>) => Promise<void>;
  writeActivityMarker: (runId: string, nowMs: number, opts?: ExecutionRunActivityMarkerOptions) => Promise<void>;
  finishRun: FinishRun;
  executeBoundedRun: ExecuteBoundedRun;
  send: (
    runId: string,
    params: Readonly<{
      message: string;
      resume?: boolean;
      delivery?: unknown;
      localInputId?: string;
      resultContract?: ExecutionRunResultContractV1;
      structuredInput?: import('@happier-dev/protocol').HappierStructuredInputV1;
      causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
      actionRequestAttributionV1?: import('@happier-dev/protocol/actions/actionRequestAttributionV1').ActionRequestAttributionV1;
    }>,
  ) => Promise<{ ok: boolean; errorCode?: string; error?: string }
    & Pick<NonNullable<ExecutionRunState['error']>, 'failureCause' | 'runtimeIssueV1'>>;
  enqueueRetainedRunInitialInput?: (input: Readonly<{
    runId: string;
    text: string;
    localId: string;
    requestedAction: Readonly<{ v: 1; kind: 'enqueue' }>;
  }>) => Promise<SessionInputAdmissionResultV1>;
  voiceAgentManager: VoiceAgentManager;
  onPublicStateUpdated?: NotifyExecutionRunPublicStateUpdate;
  readDetachedTranscriptPublisher?: ReadDetachedExecutionRunTranscriptPublisher;
  /**
   * Attach this exact retained Run occurrence to canonical target-aware Session
   * input. The bridge owns the composition; start only knows when a retained
   * occurrence became current. It returns the occurrence's release operation.
   */
  attachRetainedRunSessionInput?: AttachRetainedRunSessionInput;
  /** Register the current controller before native provisioning can compose MCP. */
  registerRunOccurrence?: RegisterExecutionRunOccurrence;
  resolveSideQuestionNativeFork?: (
    params: ExecutionRunManagerStartParams,
    parent: ExecutionRunAppliedParentSelection | undefined,
    callbacks: Pick<NonNullable<ExecutionRunBackendStartContext['sideQuestionNativeFork']>, 'onOpened' | 'prepareReplay'>,
  ) => ExecutionRunBackendStartContext['sideQuestionNativeFork'];
  resolveSideQuestionReplaySeed?: (
    params: ExecutionRunManagerStartParams,
    authorization?: ExternalActionExecutionAuthorizationV1,
  ) => Promise<string | undefined>;
}>;

export function resolveExecutionRunStartIdentity(params: ExecutionRunManagerStartParams) {
  const requester = params.requesterExecutionAuthorization ?? readRunRequesterAuthorization(params.projectLaunchContext?.ingress);
  const reviewChoicesReceipt = params.intent === 'review'
    ? params.sessionId === null
      ? readRequesterReviewKey(requester)?.runSignIns?.reviewChoicesReceipt
        ?? readRequesterAccountActionContext(requester)?.runSignIns?.reviewChoicesReceipt
      : requester?.binding.restrictedReviewStartCodec && requester.binding.restrictedTarget
        ? readRequesterReviewKey(requester)?.runSignIns?.reviewChoicesReceipt
        : undefined
    : undefined;
  const actionRequestId = reviewChoicesReceipt ? requester?.binding.requestId : params.actionRequestId?.trim();
  const requestBoundRunId = actionRequestId
    ? deriveExecutionRunIdFromActionRequestId(actionRequestId, reviewChoicesReceipt ? undefined : params.fanoutIndex)
    : null;
  return { requestBoundRunId, reviewChoicesReceipt, runId: requestBoundRunId ?? `run_${randomUUID()}` };
}

export async function startExecutionRun(args: StartExecutionRunArgs): Promise<ExecutionRunStartResult> {
  return await runWithScmExecutionRunAccountScope({
    admittedAccountId: args.params.admittedAccountId,
    requesterWorkAttributionV1: args.params.requesterWorkAttributionV1,
    executionAuthorization: args.params.requesterExecutionAuthorization ?? args.params.projectLaunchContext?.ingress?.callerInputAuthorization,
  }, () => startExecutionRunInAccountScope(args));
}

function clipExecutionRunTitle(title: string): string {
  return title.trim().slice(0, EXECUTION_RUN_TITLE_MAX_LENGTH).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
}

async function startExecutionRunInAccountScope(args: StartExecutionRunArgs): Promise<ExecutionRunStartResult> {
  if (args.params.actionRequestAttributionV1) args = { ...args, params: { ...args.params,
    actionRequestAttributionV1: materializeActionRequestAttributionV1(args.params.actionRequestAttributionV1) } };
  const { requestBoundRunId, reviewChoicesReceipt, runId } =
    args.nativeStart?.identity ?? resolveExecutionRunStartIdentity(args.params);
  if (requestBoundRunId) {
    await args.recoverRetainedRun?.(requestBoundRunId);
    const existing = args.runs.get(requestBoundRunId);
    if (existing) return projectExistingExecutionRunStartResult(existing);
  }
  // Generated role guidance cannot supply an authored review scope.
  assertPreparedReviewRunStartAllowed(args.params);
  admitExecutionRunMachinePolicy(args.params);
  // The scoped daemon request can outlive a maintenance read. Retain this
  // pending start through that transport, without consuming Run capacity.
  const releasePreparation = args.budgetRegistry?.retainExecutionRunPreparation(runId, args.params.intent, args.params.requesterWorkAttributionV1);
  try {
    let admittedAuthorization: ExternalActionExecutionAuthorizationV1 | void;
    try {
      const unknownListedActions = describeUnknownToolListActions(args.params);
      if (unknownListedActions) throw createExecutionRunCodedError('execution_run_invalid_action_input', unknownListedActions);
      admittedAuthorization = await args.admitStart?.(runId);
    } catch (error) {
      throw markExecutionRunStartFailure(error, 'noRunCreated');
    }
    try {
      return await (admittedAuthorization
        ? runWithScmAccountScope(admittedAuthorization.binding.accountId,
          () => startAdmittedExecutionRun(args, runId, requestBoundRunId, reviewChoicesReceipt, admittedAuthorization), admittedAuthorization)
        : startAdmittedExecutionRun(args, runId, requestBoundRunId, reviewChoicesReceipt));
    } catch (error) {
      const created = args.runs.get(runId);
      if (created) {
        // Voice Start opens an interactive runtime. If opening it failed, the
        // published Run still records the failure and the caller gets its cause.
        if (created.intent === 'voice_agent' && created.status !== 'failed') throw error;
        return projectExistingExecutionRunStartResult(created);
      }
      args.onUncreatedRunStartEnded?.(runId);
      if (!args.nativeStart) {
        try {
          await args.params.projectLaunchContext?.disposeNativeOperation?.();
        } catch {
          logger.warnLocalFile('[EXECUTION RUN] Project launch cleanup failed after Start refusal', { runId });
        }
      }
      throw markExecutionRunStartFailure(error, 'noRunCreated');
    }
  } finally {
    releasePreparation?.();
  }
}

async function startAdmittedExecutionRun(
  args: StartExecutionRunArgs, runId: string, requestBoundRunId: string | null,
  reviewChoicesReceipt?: string,
  admittedAuthorization?: ExternalActionExecutionAuthorizationV1,
): Promise<ExecutionRunStartResult> {
  let workflowReviewBootstrap: ReturnType<typeof readClaimedWorkflowBootstrap> = undefined;
  if (args.params.intent === 'review' || args.params.installedReviewCustody) {
    const launch = args.params.projectLaunchContext;
    const ingress = launch?.ingress;
    const step = (ingress?.localActionContext?.externalActionExecutionAuthorization
      ?? readRunRequesterAuthorization(ingress))?.binding.enrolledWorkflowRunStep;
    const claimed = step?.pressed ? readClaimedWorkflowBootstrap(ingress, step.runId) : undefined;
    const authorization = claimed?.reviewAuthorization;
    const round = authorization && ReviewRoundBindingV1Schema.safeParse(readRecord(args.params.intentInput)?.reviewRound).data;
    // The verified step starts the reviewer; the claimed Workflow already holds its named Review.
    workflowReviewBootstrap = round && authorization?.binding.workflowStartRuns?.reviewId === round.reviewId ? claimed : undefined;
    const requesterReviewPorts = args.params.requesterReviewPorts
      ?? (workflowReviewBootstrap && authorization
        ? bindAdmittedReviewRunPorts(authorization,
          projectRequesterReviewArtifactKey(workflowReviewBootstrap.credentials.heldWorkflowRun?.birth.reviewKey))
        : bindRequesterReviewRunPorts({
          authorization: args.params.requesterExecutionAuthorization ?? admittedAuthorization ?? ingress?.callerInputAuthorization,
          bootstrap: launch?.requester?.bootstrap ?? ingress?.requesterSessionBootstrap,
        }));
    if (requesterReviewPorts) {
      args = { ...args, params: { ...args.params, requesterReviewPorts } };
    } else if (args.params.installedReviewCustody === 'refused') {
      // A Follow up settles no round and publishes no findings. Its Run keeps the answer that can't be saved with the finding.
      const followUp = args.params.intent === 'review'
        && readRecord(args.params.intentInput)?.reviewRoundSettlement !== 'execution'
        && ReviewFollowUpIntentInputSchema.safeParse(args.params.intentInput).success;
      if (!followUp) throw createReviewRunCustodyRefusal();
    }
  }
  const native = args.nativeStart
    ? await args.nativeStart.operation
    : await args.params.projectLaunchContext?.prepareNativeOperation?.(
      args.params.cwd ?? args.hostWorkingDirectory ?? sessionWorkingDirectory(),
      args.params.signal ?? new AbortController().signal, runId);
  return await (native?.memberIdentity
    ? runWithScmComparisonOperations(createMemberScmComparisonOperations({ native,
      signal: native.signal }),
      () => startAdmittedExecutionRunInWorkspace(args, runId, requestBoundRunId, reviewChoicesReceipt, admittedAuthorization, workflowReviewBootstrap))
    : startAdmittedExecutionRunInWorkspace(args, runId, requestBoundRunId, reviewChoicesReceipt, admittedAuthorization, workflowReviewBootstrap));
}

async function startAdmittedExecutionRunInWorkspace(
  args: StartExecutionRunArgs, runId: string, requestBoundRunId: string | null,
  reviewChoicesReceipt?: string,
  admittedAuthorization?: ExternalActionExecutionAuthorizationV1,
  workflowReviewBootstrap?: ReturnType<typeof readClaimedWorkflowBootstrap>,
): Promise<ExecutionRunStartResult> {
  const authoredJob = args.authoredInstructions ?? args.params.instructions;
  const { launchProfileId } = args.params;
  let launchProfileRevision = args.params.launchProfileRevision;
  const task = readExecutionRunBackgroundTaskIdV1(args.params);
  const callerPermissionCeiling = args.params.causalPermissionAuthority?.admittedPermissionCeiling;
  // Bounded starts dispatch their first input directly, outside Session Pending admission.
  if (args.params.sessionId === null || args.params.runClass === 'bounded') {
    const authority = resolveExecutionRunInputAuthority({ permissionMode: args.params.permissionMode,
      ...(Object.hasOwn(args.params, 'causalPermissionAuthority') ? { causalPermissionAuthority: args.params.causalPermissionAuthority } : {}),
    });
    if (!authority.ok) throw markExecutionRunStartFailure(Object.assign(new Error(authority.error), { code: authority.errorCode }), 'noRunCreated');
    args = { ...args, params: { ...args.params, causalPermissionAuthority: authority.causalPermissionAuthority } };
  }
  const ingress = args.params.projectLaunchContext?.ingress;
  const executionAuthorization = args.params.requesterExecutionAuthorization ?? admittedAuthorization ?? readRunRequesterAuthorization(ingress);
  const requesterAccountId = executionAuthorization?.binding.accountId ?? ingress?.machineAdmission?.actorAccountId
    ?? args.params.requesterWorkAttributionV1?.accountId;
  // The captured Session/Machine reader is the local requester's source only
  // when the admission did not identify a different Account.
  const scoped = isScopedDetachedRunAuthorization(executionAuthorization)
    && (args.params.sessionId === null || (args.params.attachedReviewUsesRunSignIns === true
      && executionAuthorization?.binding.accountEncryptionMode === 'plain'));
  const foreign = requesterAccountId !== undefined && requesterAccountId !== args.runtimeAccountId;
  const resolveSnapshot = args.resolveAccountSettingsSnapshot;
  const bootstrap = ingress?.requesterSessionBootstrap ?? args.params.projectLaunchContext?.requester?.bootstrap;
  const requesterBootstrap = bootstrap && (!requesterAccountId || bootstrap.attribution.accountId === requesterAccountId)
    ? bootstrap : undefined;
  const requesterOperation = readRequesterAccountActionContext(executionAuthorization)?.savedSecretOperationContext
    ?? requesterBootstrap?.savedSecretOperationContext;
  let sessionAccountSnapshot: ReturnType<NonNullable<typeof resolveSnapshot>> | undefined;
  const readSessionAccountSnapshot = () => resolveSnapshot
    ? sessionAccountSnapshot ??= resolveSnapshot({ signal: args.params.signal }) : undefined;
  let admitUsageLimitRecovery: (() => Promise<void>) | undefined;
  try {
    const roleId = args.params.roleId ?? resolveExecutionRunImplicitRoleIdV1(args.params.intent);
    const heldReviewRoles = args.params.intent === 'review' && roleId === resolveExecutionRunImplicitRoleIdV1('review')
      ? readRequesterReviewRoles(executionAuthorization) : undefined;
    const frozenRole = args.params.resolvedRole ?? (roleId
      ? readSessionRolesV1(args.params.roleSessionMetadata)?.sessionRoles[roleId] : undefined);
    const readRequesterOperation = async () => {
      if (requesterOperation || foreign || scoped || workflowReviewBootstrap || !resolveSnapshot?.readOperationContext) return requesterOperation;
      await readSessionAccountSnapshot();
      return resolveSnapshot.readOperationContext() ?? undefined;
    };
    let accountRoleOverrides: AccountRoleOverridesReadV1 | undefined;
    if (roleId && !frozenRole) {
      // An encrypted Review or Workflow can use the Roles its requester brought to the computer.
      const workflowCredentials = workflowReviewBootstrap?.credentials ?? requesterBootstrap?.credentials;
      const heldRun = workflowCredentials?.heldWorkflowRun;
      const workflowRoles = heldRun?.birth.roles ?? workflowCredentials?.pressedWorkflowRun?.roles;
      const heldRoles = workflowRoles ?? heldReviewRoles;
      const leftOut = heldRoles?.leftOut.find(entry => entry.roleId === roleId);
      if (leftOut) throw createActionExecuteFailureError(createRoleLeftOutFailureV1(leftOut));
      const operation = await readRequesterOperation();
      // Withheld Settings hold stand-in rows, never this person's own changes: only what their start brought counts.
      const readableOperation = operation?.settingsWithheld ? undefined : operation;
      const readAdmittedFacts = readableOperation || heldRun || heldReviewRoles || scoped || workflowReviewBootstrap
        ? undefined : resolveSnapshot?.readAdmittedFacts;
      const admittedOverrides = readAdmittedFacts
        ? await demandAdmittedRoleOverrides(readAdmittedFacts, requesterAccountId, args.params.signal) : undefined;
      accountRoleOverrides = heldReviewRoles
        ? readRequesterRoleOverridesV1(heldReviewRoles.own.status === 'ready' ? heldReviewRoles : undefined)
        : readableOperation ? await prepareActiveAccountRoleOverrides({ operationContext: readableOperation, signal: args.params.signal })
        : heldRun || workflowRoles ? readRequesterRoleOverridesV1(heldRoles)
        : (scoped || workflowReviewBootstrap?.credentials.pressedWorkflowRun)
          && (workflowReviewBootstrap?.reviewAuthorization ?? executionAuthorization)?.binding.accountEncryptionMode === 'plain'
          && roleId === resolveExecutionRunImplicitRoleIdV1('review') && !args.params.roleId
          ? { status: 'ready', overrides: {} }
        : admittedOverrides ?? { status: 'unavailable', reason: foreign || scoped ? 'credentials-unavailable' : 'source-unavailable' };
    }
    const role = resolveExecutionRunRoleV1({
      roleId,
      resolvedRole: args.params.resolvedRole,
      accountRoleOverrides,
      sessionMetadata: args.params.roleSessionMetadata,
      defaultEngine: { agentTargetKey: buildBackendTargetKeyV2(readBackendTargetRefV2(args.params.backendTarget)) },
    });
    // Preserve the role owner's typed cause before requiring admitted start context.
    if (args.params.roleId && !args.params.resolvedRole && !heldReviewRoles) {
      throw Object.assign(new Error('The requested role has no admitted start context.'), {
        code: 'target_unavailable',
        details: withExecutionRunStartFailureDetails({ executionRunStart: { v: 1, runCreation: 'noRunCreated',
          refusal: { code: 'agent_start_context_unavailable', phase: 'agent_start_context' },
        } }, 'noRunCreated'),
      });
    }
    const inheritedMemory = args.params.sessionId && args.params.roleSessionMetadata
      ? await prepareSessionMemoryInheritance({ metadata: readRecord(args.params.roleSessionMetadata),
        credentials: args.params.promptCredentials })
      : null;
    const startedCrewRow = args.params.startedCrewRow;
    const { workflowRolePrompt } = args.params;
    const workflowRoleBlocks = workflowRolePrompt
      ? (await resolveCliPromptStackSystemAppendBlocks({
        surface: 'coding',
        profileId: args.params.launchProfileId,
        accountEntries: [],
        profileEntries: workflowRolePrompt.references,
        credentials: workflowRolePrompt.credentials,
        signal: args.params.signal,
        requireRequesterCredentialScope: true,
        omitUnavailableOptionalProfileEntries: true,
      })).blocks
      : [];
    const readsPresetForPrompt = args.params.admittedRunPromptBehaviorOverrides === undefined;
    const readsPresetForRecovery = args.detachedUsageLimitRecoveryContext || args.admitsAttachedUsageLimitRecovery;
    const presetSource = launchProfileId && !args.broughtPreset && (readsPresetForPrompt || readsPresetForRecovery)
      ? await readRequesterOperation()
      : undefined;
    const presets = presetSource && await readExecutionRunPresets(Object.assign(async () => presetSource.readSnapshot(),
      { readOperationContext: () => presetSource }), args.params.signal);
    const preset = args.broughtPreset ?? presets?.visibleProfiles.find(profile => profile.id === launchProfileId);
    launchProfileRevision ??= preset && !args.broughtPreset ? readOpenedLaunchProfileRevisionV1(preset) : undefined;
    const crewSetup = startedCrewRow && readSessionRolesV1(args.params.roleSessionMetadata)
      ?.crew?.rows.find(row => row.rowId === startedCrewRow.rowId)?.setup;
    const turn = args.params.actionRequestAttributionV1;
    const isSessionAccount = !foreign && !isFromAnotherPersonV1(turn, args.runtimeAccountId);
    const nearer: LeveledSettingNearerLayerV1[] = [];
    const botSettings = args.directLeadSessionCaller || args.admitsAttachedUsageLimitRecovery && isSessionAccount
      ? readSessionBotSettingsV1(args.params.roleSessionMetadata) : undefined;
    if (args.directLeadSessionCaller && botSettings) nearer.push({ source: 'bot', settings: botSettings });
    if (preset && 'settings' in preset && preset.settings) nearer.push({ source: 'preset', settings: preset.settings });
    if (crewSetup?.kind === 'custom' && crewSetup.setup.settings) nearer.push({ source: 'crew-row', settings: crewSetup.setup.settings });
    const loadAttachedManagedDefaults = args.loadAttachedManagedDefaults;
    const requesterMatchesTurn = turn === undefined || isSessionAccount
      || (foreign && turn.requester?.accountId === requesterAccountId);
    const attachedRequesterOperation = requesterMatchesTurn ? requesterOperation : undefined;
    let attachedContext: Promise<ManagedSessionDefaultsContext> | undefined;
    const readAttachedContext = () => attachedContext ??= (async () => {
      if (!loadAttachedManagedDefaults) return {};
      const snapshot = attachedRequesterOperation || !isSessionAccount ? undefined : await readSessionAccountSnapshot();
      const operation = attachedRequesterOperation ?? (isSessionAccount ? resolveSnapshot?.readOperationContext?.() ?? undefined : undefined);
      return loadAttachedManagedDefaults({ ...args.params, requesterExecutionAuthorization: executionAuthorization },
        operation, snapshot, isSessionAccount);
    })();
    const recoveryId = USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID;
    const recoveryLayers: LeveledSettingNearerLayerV1[] = nearer.filter(layer => layer.source === 'preset');
    if (args.admitsAttachedUsageLimitRecovery && isSessionAccount && botSettings) {
      recoveryLayers.unshift({ source: 'bot', settings: botSettings });
    }
    admitUsageLimitRecovery = async () => {
      // A Run starts without its recovery choice; only what it does at the limit is held.
      const recoveryContext = args.admitsAttachedUsageLimitRecovery
        ? await readAttachedContext().catch((error: unknown) => {
          const unread = unreadRunManagedDefaults(error, args.params.signal);
          return { ...unread, readFailures: { ...unread.readFailures, member: unread.readFailures?.team } };
        })
        : args.detachedUsageLimitRecoveryContext;
      if (!recoveryContext) return;
      const decision = resolveLeveledSettingV1({ ...recoveryContext, id: recoveryId, nearer: recoveryLayers });
      args = { ...args, params: { ...args.params, usageLimitRecoveryPreference: projectUsageLimitRecoveryAdmissionV1(decision) } };
    };
    const attachedTarget = args.params.runnerAgentTarget ?? args.params.backendTarget;
    const selectedAgent = args.params.sessionId !== null && !args.params.resumeHandle && !args.params.agentAccountSettings
      ? args.contributions?.agentDefinitionsById.get(resolveExecutionRunRuntimeBackendId(attachedTarget))?.identity : undefined;
    const agentAccountSettings = args.params.prepareAgentAccountSettings
      ? await args.params.prepareAgentAccountSettings(nearer)
      : selectedAgent ? await admitAgentAccountSettings({
          agent: selectedAgent, declarations: args.contributions?.settings, context: readAttachedContext, nearer,
          readPluginAccountSettings: async model => {
            const operation = attachedRequesterOperation ?? (isSessionAccount ? await readRequesterOperation() : undefined);
            if (!operation || operation.settingsWithheld) return { failure: createRequesterSettingsUnavailableFailure(
              'requester_account_settings', operation?.settingsWithheld ? REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 : undefined,
            ) };
            const source = createRequesterPluginSettingsSource({
              bootstrap: { credentials: operation.credentials, serverHttpBaseUrl: operation.serverHttpBaseUrl, savedSecretOperationContext: operation },
              isCurrent: () => operation.isCurrent(args.params.signal), signal: args.params.signal,
            });
            return createAgentPluginAccountSettingsReader(source, args.params.signal)(model);
          },
        }) : args.params.agentAccountSettings;
    if (agentAccountSettings) args = { ...args, params: { ...args.params, agentAccountSettings } };
    if (loadAttachedManagedDefaults && args.params.tellLeadWhenQuietAfterMs === undefined
      && receivesAttachedHelperQuietReport(args.params, resolveRetainedLaunchOrigin(args.params))) {
      const tellLeadWhenQuietAfterMs = readAdmittedHelperQuietInterval(resolveLeveledSettingV1({
        ...await readAttachedContext(), id: 'coordinationHelperQuietReport', nearer,
      }));
      args = { ...args, params: { ...args.params, tellLeadWhenQuietAfterMs } };
    }
    if (args.params.launchProfileId || role || startedCrewRow || inheritedMemory?.promptStack.length) {
      const agentId = resolveExecutionRunRuntimeBackendId(args.params.runnerAgentTarget ?? args.params.backendTarget);
      const agentCatalog = args.contributions?.agentDefinitionsById
        ?? readAgentCatalogSnapshot({ agentId }).agentDefinitionsById;
      const plan = await resolveEffectiveCodingPromptPlan({
        toolDelivery: resolveAgentToolsDelivery(agentId, agentCatalog.get(agentId)?.catalogEntry ?? null),
        credentials: args.params.promptCredentials,
        settings: args.params.accountSettings,
        profileId: launchProfileId,
        ...(preset ? { currentProfile: preset }
          : readsPresetForPrompt && presets ? { currentProfile: null }
          // This computer can't read the person's Presets. Their Crew row still starts, without its Preset's instructions.
          : startedCrewRow ? { currentProfile: null } : {}),
        admittedPromptBehaviorOverrides: args.params.admittedRunPromptBehaviorOverrides,
        baseOverride: null,
        memoryRecallGuidanceEnabled: false,
        ...(inheritedMemory ? { memoryEnabled: inheritedMemory.memoryEnabled, sessionEntries: inheritedMemory.promptStack } : {}),
        ...(role || startedCrewRow ? { roleContext: {
          source: 'execution_run',
          ...(role ? { role } : {}), ...(startedCrewRow ? { startedCrewRow } : {}),
          notes: readSessionRolesV1(args.params.roleSessionMetadata)?.notes,
        } } : {}),
      });
      let secondOpinionInput: Readonly<Record<string, unknown>> | undefined;
      if (role?.roleId === 'second_opinion') {
        const intentInput = readRecord(args.params.intentInput) ?? {};
        const cwd = args.params.cwd ?? sessionWorkingDirectory();
        const fingerprint = await readWorktreeChangeFingerprint(cwd);
        const supplied = readRecord(intentInput.input) ?? {};
        const diff = supplied.diff === undefined ? await runScmCommand({
          bin: 'git',
          cwd,
          args: ['diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--'],
        }) : null;
        secondOpinionInput = {
          ...intentInput,
          resultSchema: SECOND_OPINION_RESULT_SCHEMA_V1,
          input: {
            ...supplied,
            question: supplied.question ?? args.params.instructions ?? '',
            goal: supplied.goal ?? null,
            changeFingerprint: fingerprint.kind === 'available' ? fingerprint.fingerprint : null,
            diff: supplied.diff ?? (diff?.success ? diff.stdout : null),
            ...(diff && !diff.success ? { diffUnavailable: diff.outputLimitExceeded ? 'output_limit_exceeded' : 'scm_unavailable' } : {}),
            transcriptPointer: supplied.transcriptPointer ?? (args.params.sessionId ? { sessionId: args.params.sessionId } : null),
          },
        };
      }
      const reviewToolId = resolveExecutionRunRuntimeBackendId(args.params.backendTarget);
      let mayChangeFiles = false;
      if (args.params.intent === 'review' && role?.workspaceWrites === 'deny') {
        const ownerAccountId = args.runtimeAccountId;
        const cause = args.params.actionRequestAttributionV1;
        const binding = (executionAuthorization ?? readRunRequesterAuthorization(ingress))?.binding;
        // The owner's own Agent, unless it may not write itself, or the owner's own unlimited token.
        const ownerDelegated = ownerAccountId !== undefined && !foreign && args.params.admittedAccountId === ownerAccountId
          && !isFromAnotherPersonV1(cause, ownerAccountId)
          && readExecutionRunStartLimits(null, args.params.roleSessionMetadata).workspaceWrites !== 'deny'
          && callerPermissionCeiling !== 'read-only' && callerPermissionCeiling !== 'plan'
          && !(binding && 'credentialId' in binding && isApiTokenGrantRestrictedV1(binding.grant))
          && (cause?.requester?.accountId === ownerAccountId
            || binding?.accountId === ownerAccountId && 'credentialId' in binding && isOriginalExternalActionCustody(binding));
        mayChangeFiles = Boolean(args.requestedByOwner || args.params.ownWorkflowStep || ownerDelegated)
          && decidePickedReviewToolWritesV1(role, readAgentExecutionRunCapabilities((args.contributions?.agentDefinitionsById
            ?? readAgentCatalogSnapshot({ agentId: reviewToolId }).agentDefinitionsById).get(reviewToolId)?.richDefinition?.definition)) === 'may_change_files';
      }
      args = {
        ...args,
        params: {
          ...args.params,
          instructions: [plan.text, ...workflowRoleBlocks, args.params.instructions ?? ''].filter(Boolean).join('\n\n'),
          ...(role ? { workspaceWrites: resolveWorkspaceWritesV1(
            heldReviewRoles ? 'deny' : args.params.workspaceWrites,
            role.workspaceWrites === 'deny' && mayChangeFiles ? undefined : role.workspaceWrites,
          ) ?? 'allow' } : {}),
          ...(secondOpinionInput ? { intentInput: secondOpinionInput } : {}),
        },
      };
    } else if (workflowRoleBlocks.length) {
      args = { ...args, params: {
        ...args.params,
        instructions: [...workflowRoleBlocks, args.params.instructions ?? ''].filter(Boolean).join('\n\n'),
      } };
    }
  } catch (error) {
    throw markExecutionRunStartFailure(error, 'noRunCreated');
  }
  const profile = args.profileCatalog
    ? resolveExecutionRunIntentProfileFromCatalog(
        args.profileCatalog,
        args.params.intent,
        args.params.profileId,
        args.params.profileSourceCustody,
      )
    : resolveExecutionRunIntentProfile(args.params.intent);
  if (args.params.sessionId === null && profile.supportsDetached !== true) {
    throw executionRunNotAllowed(`Execution-run intent '${args.params.intent}' requires a Session scope`);
  }
  if (requestBoundRunId) {
    const existing = args.runs.get(requestBoundRunId);
    if (existing) return projectExistingExecutionRunStartResult(existing);
  }
  let childSelection: ResolvedExecutionRunChildSelection;
  const sideQuestion = args.params.intent === 'side_question';
  let voiceCommit: ResolvedExecutionRunChildSelection | undefined;
  let parent: ExecutionRunAppliedParentSelection | undefined;
  try {
    const lifecycle = args.childSelectionContext?.lifecycle ?? 'independent';
    const originalParams = args.params;
    const voiceInput = originalParams.intent === 'voice_agent'
      ? ExecutionRunVoiceAgentIntentInputV1Schema.parse(originalParams.intentInput ?? {}) : null;
    const primaryModelId = voiceInput ? originalParams.modelId ?? originalParams.chatModelId : originalParams.modelId;
    const providerRegistry = args.contributions?.providersByContributionKey
      ? { providersByContributionKey: args.contributions.providersByContributionKey } : undefined;
    const voiceCommitSelectionInput = voiceInput ? {
      backendTarget: originalParams.runnerAgentTarget ?? originalParams.backendTarget,
      ...(args.contributions ? { agentCatalogEntry: args.contributions.agentDefinitionsById
        .get(resolveExecutionRunRuntimeBackendId(originalParams.runnerAgentTarget ?? originalParams.backendTarget))?.catalogEntry ?? null } : {}),
      providerRegistry,
      lifecycle,
      modelId: originalParams.commitModelId === 'default' ? undefined : originalParams.commitModelId,
      modelSelection: originalParams.commitModelId === 'default' ? null : voiceInput.commitModelSelection,
      teamCredentialModel: originalParams.commitModelId === 'default' ? undefined : voiceInput.commitTeamCredentialModel,
      connectedServices: originalParams.connectedServices,
      connectedServicesDefaultServiceIds: originalParams.connectedServicesDefaultServiceIds,
    } : null;
    const primaryParentRead = executionRunChildSelectionParentRead({ ...originalParams, lifecycle, modelId: primaryModelId });
    const commitParentRead = voiceCommitSelectionInput ? executionRunChildSelectionParentRead(voiceCommitSelectionInput) : 'none';
    const needsAppliedParent = primaryParentRead === 'required' || commitParentRead === 'required';
    if ((primaryParentRead !== 'none' || commitParentRead !== 'none' || (sideQuestion && lifecycle === 'attached'))
      && !args.childSelectionContext?.resolvedSelection) {
      try {
        parent = await args.childSelectionContext?.readAppliedParentSelection?.({
          waitForReady: needsAppliedParent,
          ...(!voiceInput && !sideQuestion && isExecutionRunNativeAutomaticModelSelection(originalParams.modelSelection)
            ? { accountOnly: true as const } : {}),
          ...(originalParams.signal ? { signal: originalParams.signal } : {}),
        }) ?? { status: 'unavailable' };
      } catch {
        originalParams.signal?.throwIfAborted();
        parent = { status: 'unavailable' };
      }
    }
    const agentDefaultSelection = originalParams.childSelection === 'agentDefault'
      ? resolveExecutionRunAgentDefaultSelection(originalParams) : null;
    if (originalParams.childSelection === 'agentDefault' && !originalParams.accountSettings) {
      throw Object.assign(new Error('The child Account defaults are unavailable. Choose an explicit model.'), { code: 'execution_run_child_default_unavailable' });
    }
    childSelection = args.childSelectionContext?.resolvedSelection ?? resolveExecutionRunChildSelection({
      backendTarget: originalParams.runnerAgentTarget ?? originalParams.backendTarget,
      ...(args.contributions ? { agentCatalogEntry: args.contributions.agentDefinitionsById
        .get(resolveExecutionRunRuntimeBackendId(originalParams.runnerAgentTarget ?? originalParams.backendTarget))?.catalogEntry ?? null } : {}),
      providerRegistry,
      lifecycle,
      modelId: primaryModelId,
      modelSelection: originalParams.modelSelection,
      teamCredentialModel: originalParams.teamCredentialModel,
      connectedServices: originalParams.connectedServices,
      connectedServicesDefaultServiceIds: originalParams.connectedServicesDefaultServiceIds,
      parent,
      ...(originalParams.childSelection ? { childSelection: originalParams.childSelection,
        agentDefaultSelection } : {}),
    });
    if (voiceCommitSelectionInput) {
      voiceCommit = resolveExecutionRunChildSelection({
        ...voiceCommitSelectionInput,
        parent,
      });
    }
    const chosenOptions = originalParams.sessionConfigOptionOverrides;
    const inheritedEffort = childSelection.reasoningEffort;
    args = { ...args, params: {
      ...originalParams,
      // An effort named at the start stays; the admitted options keep the inherited one for a later resume.
      ...(inheritedEffort && !chosenOptions?.overrides[inheritedEffort.optionId]
        && !chosenOptions?.overrides[PROVIDER_REASONING_EFFORT_OPTION_ID] ? {
        sessionConfigOptionOverrides: { v: 1, updatedAt: chosenOptions?.updatedAt ?? args.getNowMs(), overrides: {
          ...chosenOptions?.overrides,
          [inheritedEffort.optionId]: {
            updatedAt: inheritedEffort.optionId === PROVIDER_REASONING_EFFORT_OPTION_ID
              ? RUN_CARRIED_PROVIDER_EFFORT_AT : args.getNowMs(),
            value: inheritedEffort.value,
          },
        } },
      } : {}),
      modelId: childSelection.modelId,
      modelSelection: childSelection.modelSelection,
      teamCredentialModel: childSelection.teamCredentialModel,
      connectedServices: childSelection.connectedServices,
      ...(voiceCommit ? {
        chatModelId: childSelection.modelId,
        commitModelId: voiceCommit.modelId,
        intentInput: { ...readRecord(originalParams.intentInput), commitModelSelection: voiceCommit.modelSelection,
          commitTeamCredentialModel: voiceCommit.teamCredentialModel },
      } : {}),
    } };
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'execution_run_child_choice_required') {
      const details = 'details' in error ? readRecord(error.details) : null;
      Object.assign(error, { details: { ...details, childChoice: projectExecutionRunChildChoiceV1({
        agentTargetKey: buildBackendTargetKeyV2(readBackendTargetRefV2(args.params.backendTarget)),
        parentModelSelection: readExecutionRunParentChoiceModel(parent),
        parentRouteCompatibility: readRecord(details?.providerError)?.code === 'provider_compatibility_unverified' ? 'unverified' : 'incompatible',
      }) } });
    }
    throw markExecutionRunStartFailure(error, 'noRunCreated');
  }
  const { modelSelection, teamCredentialModel } = childSelection;
  const backgroundTaskDirect = task !== undefined && args.params.permissionMode === 'no_tools'
    && (teamCredentialModel ? teamCredentialModel.deliveryMode === 'brokered'
      : modelSelection !== undefined && isSessionModelRefSourceBound(modelSelection));
  let initialSecretReferenceEnvironment:
    Readonly<Record<string, string>> | undefined;
  if (args.admitSecretReferenceOverlay || args.params.secretReferenceOverlay || args.params.requiredMachineSecretNames?.length) {
    if (!args.admitSecretReferenceOverlay) {
      throw markExecutionRunStartFailure(
        Object.assign(new Error('Execution-run Saved Secret admission is unavailable'), {
          code: 'provider_secret_unavailable',
        }),
        'noRunCreated',
      );
    }
    try {
      initialSecretReferenceEnvironment =
        await args.admitSecretReferenceOverlay({ foreign: foreign || scoped, operation: requesterOperation,
          onAccountSnapshot: snapshot => { sessionAccountSnapshot ??= Promise.resolve(snapshot); } });
    } catch (error) {
      if ((error instanceof LaunchSecretReferenceOverlayError || error instanceof SavedSecretOperationAdmissionError)
        && error.reason === 'reference_unavailable'
        && (args.params.accountSettings?.settingsWithheld === true || requesterOperation?.settingsWithheld || requesterBootstrap?.settingsWithheld)) {
        throw markExecutionRunStartFailure(
          createRequesterSettingsUnavailableError('saved_secret', REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1),
          'noRunCreated',
        );
      }
      throw markExecutionRunStartFailure(error, 'noRunCreated');
    }
  }
  try {
    await admitUsageLimitRecovery?.();
  } catch (error) {
    throw markExecutionRunStartFailure(error, 'noRunCreated');
  }
  if (requestBoundRunId) {
    const existing = args.runs.get(requestBoundRunId);
    if (existing) return projectExistingExecutionRunStartResult(existing);
  }
  const { prepareSharedWorkspace } = args.params;
  if (prepareSharedWorkspace) {
    try {
      if (args.params.workspaceWrites === 'deny') {
        throw Object.assign(new Error('Workspace writes are unavailable for this Run'), { code: 'execution_run_not_allowed' });
      }
      const placement = await prepareSharedWorkspace(runId, args.prepareWorkspaceTarget);
      args = { ...args, params: { ...args.params, ...placement, prepareSharedWorkspace: undefined } };
    } catch (error) {
      throw markExecutionRunStartFailure(error, 'noRunCreated');
    }
  }
  if (args.params.sessionId !== null && args.params.startedCrewRow !== undefined) {
    const directoryReadiness = await ensureSessionDirectory({
      directory: args.params.cwd ?? args.hostWorkingDirectory ?? sessionWorkingDirectory(),
      approvedNewDirectoryCreation: false,
    });
    if (!directoryReadiness.ok && directoryReadiness.response.type === 'requestToApproveDirectoryCreation') {
      throw markExecutionRunStartFailure(createActionExecuteFailureError(
        createSessionStartFolderMissingFailure(directoryReadiness.response.directory),
      ), 'noRunCreated');
    }
  }
  // A detached Action's requester catalog port is invocation-scoped. Consume
  // it at admission and give the later runtime only the admitted schema hint.
  const usesStructuredOutputHint = args.params.intent === 'scm_diff_summary' || args.params.intent === 'review';
  let admittedNativeSchemaSupport: boolean | undefined;
  if (usesStructuredOutputHint && args.params.sessionId === null
    && args.params.readNativeOfferedModel && !usesExecutionRunProviderModel(args.params)) {
    try {
      admittedNativeSchemaSupport = await readExecutionRunSelectedModelStructuredOutputSupport({ ...args.params, profile, optionalCatalog: true });
    } catch (error) {
      throw markExecutionRunStartFailure(error, 'noRunCreated');
    }
    args = { ...args, params: { ...args.params, readNativeOfferedModel: undefined } };
  }
  const pageOutput = resolveExecutionRunPageOutput(profile, args.params);
  const computeSidechainStreamText = createExecutionRunSidechainStreamText(profile);

  const controllerOccurrenceId = randomUUID();
  const callId = formatExecutionRunTranscriptCallId(args.params.intent, randomUUID());
  const sidechainId = callId;
  const requestedConfiguration = projectExecutionRunRequestedConfiguration({
    modelId: args.params.teamCredentialModel?.modelId ?? args.params.modelSelection?.modelId ?? args.params.modelId,
    sessionConfigOptionOverrides: args.params.sessionConfigOptionOverrides,
  });
  const resolvedSelection = projectExecutionRunResolvedSelection({
    source: childSelection.selectionSource,
    modelId: childSelection.modelId,
    modelSelection: childSelection.modelSelection,
    teamCredentialModel: childSelection.teamCredentialModel,
    connectedServices: childSelection.connectedServices,
  });

  const depth = args.params.workDepth ?? 0;

  const startedAtMs = args.getNowMs();
  const backendId = resolveExecutionRunRuntimeBackendId(args.params.backendTarget);
  const {
    profileSourceCustody: startProfileSourceCustody,
    ...startParams
  } = omitExecutionRunRoleCompositionContext(args.params);
  const profileId =
    typeof args.params.profileId === 'string' && args.params.profileId.trim().length > 0
      ? args.params.profileId.trim()
      : null;
  const runtimeSettings = resolveExecutionRunRuntimeSettings({
    accountSettings: args.params.accountSettings,
  });
  // Immutable launch record (LC-F2): the re-resolvable launch intent captured once at start so every
  // backend recreation on resume rebuilds with the SAME model, config overrides, and connected-service
  // selection instead of a bare, defaulted backend. Only safe re-resolvable inputs — never env/secrets.
  const launchModelId =
    typeof args.params.modelId === 'string' && args.params.modelId.trim().length > 0
      ? args.params.modelId.trim()
      : undefined;
  const projectContext = args.params.retainedProjectContext ?? args.params.projectContext;

  const retainedLaunchOrigin = resolveRetainedLaunchOrigin(args.params);
  const tellLeadWhenQuietAfterMs = args.params.sessionId === null ? args.params.tellLeadWhenQuietAfterMs
    : receivesAttachedHelperQuietReport(args.params, retainedLaunchOrigin)
      ? args.params.tellLeadWhenQuietAfterMs === undefined ? DEFAULT_TELL_LEAD_WHEN_QUIET_AFTER_MS : args.params.tellLeadWhenQuietAfterMs
      : undefined;
  const launch = {
    ...(args.params.agentAccountSettings ? { agentAccountSettings: args.params.agentAccountSettings } : {}),
    ...(projectContext?.projectRef ? { projectRef: projectContext.projectRef } : {}),
    ...(projectContext?.sourceRef ? { projectSourceRef: projectContext.sourceRef } : {}),
    ...(args.params.runnerAgentTarget ? { runnerAgentTarget: args.params.runnerAgentTarget } : {}),
    ...(args.params.reviewOutputSelection !== undefined
      ? { reviewOutputSelection: args.params.reviewOutputSelection } : {}),
    ...(args.params.nativeSandbox !== undefined ? { nativeSandbox: args.params.nativeSandbox } : {}),
    ...(args.params.usageLimitRecoveryPreference !== undefined
      ? { usageLimitRecoveryPreference: args.params.usageLimitRecoveryPreference } : {}),
    selectionSource: childSelection.selectionSource,
    ...(childSelection.modelSelectionSource ? { modelSelectionSource: childSelection.modelSelectionSource } : {}),
    ...(args.params.cwd ? { cwd: args.params.cwd } : {}),
    ...(args.params.workspace ? { workspace: args.params.workspace } : {}),
    ...(args.params.capabilitySelection ? { capabilitySelection: args.params.capabilitySelection } : {}),
    ...(args.params.allowedTools !== undefined ? { allowedTools: args.params.allowedTools } : {}),
    ...(args.params.unlistedTools !== undefined ? { unlistedTools: args.params.unlistedTools } : {}),
    ...(args.params.acpSessionModeId ? { acpSessionModeId: args.params.acpSessionModeId } : {}),
    ...(args.params.runtimeDescriptorV1
      ? { runtimeDescriptorV1: args.params.runtimeDescriptorV1 }
      : {}),
    ...(retainedLaunchOrigin ? { launchOrigin: retainedLaunchOrigin } : {}),
    ...(tellLeadWhenQuietAfterMs === undefined ? {} : { tellLeadWhenQuietAfterMs }),
    ...(args.params.quietReport ? { quietReport: args.params.quietReport } : {}),
    ...(args.params.actionRequestAttributionV1 ? { actionRequestAttributionV1: args.params.actionRequestAttributionV1 } : {}),
    workPermissionAuthority: readExecutionRunWorkAuthority(args.params, args.params.causalPermissionAuthority),
    ...(args.params.admittedRunPromptBehaviorOverrides !== undefined
      ? { codingPromptBehaviorOverrides: args.params.admittedRunPromptBehaviorOverrides } : {}),
    ...(launchModelId ? { modelId: launchModelId } : {}),
    ...(args.params.modelSelection
      ? { modelSelection: args.params.modelSelection }
      : {}),
    ...(args.params.teamCredentialModel
      ? { teamCredentialModel: args.params.teamCredentialModel }
      : {}),
    ...(args.params.sessionConfigOptionOverrides
      ? { sessionConfigOptionOverrides: args.params.sessionConfigOptionOverrides }
      : {}),
    ...(args.params.connectedServices !== undefined
      ? { connectedServicesSelection: args.params.connectedServices }
      : {}),
    ...(!args.startEnvironment && args.params.secretReferenceOverlay
      ? { secretReferenceOverlay: args.params.secretReferenceOverlay }
      : {}),
    ...(reviewChoicesReceipt ? { reviewChoicesReceipt } : {}),
    ...(args.startEnvironment ? { startEnvironment: args.startEnvironment } : {}),
  };
  try {
    await args.admitStart?.(runId);
    await args.params.workflowObservationSink?.beforeInputAdmission?.();
  } catch (error) {
    throw markExecutionRunStartFailure(error, 'noRunCreated');
  }
  const startsHelper = args.params.intent === 'delegate'
    || (args.params.intent === 'agent' && args.params.sessionId !== null);
  const signIn = startsHelper ? await (async () => {
    const { describeStartedSignIn } = await import('@/settings/connected/describeStartedSignIn');
    const { readAccountIdFromToken } = await import('@/cloud/decodeJwtPayload');
    const accountId = args.params.admittedAccountId ?? requesterAccountId ?? args.runtimeAccountId;
    const credentials = requesterOperation?.credentials ?? args.params.promptCredentials;
    const serverHttpBaseUrl = requesterOperation?.serverHttpBaseUrl ?? credentials?.requesterSessionCredentialScope?.serverHttpBaseUrl;
    const requester = !args.params.admittedWithoutAccount && !requesterOperation?.settingsWithheld
      && credentials && accountId && serverHttpBaseUrl
      && readAccountIdFromToken(credentials.token) === accountId
      ? { credentials, serverHttpBaseUrl, operationContext: requesterOperation, signal: args.params.signal } : undefined;
    return describeStartedSignIn({ connectedServices: childSelection.connectedServices, modelSelection: childSelection.modelSelection,
      teamCredential: !!childSelection.teamCredentialModel,
      namedDefaults: args.params.connectedServicesDefaultServiceIds, requester,
      isolatedRequester: foreign || !!args.params.nativeRequester || !!args.params.admittedWithoutAccount });
  })() : undefined;
  const runStart = projectRunStartReceipt({ runId, callId, sidechainId, startContentOmissions: args.startContentOmissions,
    ...(signIn ? { signIn } : {}) });
  const startResult: ExecutionRunStartResult = {
    ...runStart,
    createdByRequest: true,
    ...(args.params.actionInvocation ? { actionInvocation: args.params.actionInvocation } : {}),
    ...(args.params.workspace ? { workspace: args.params.workspace } : {}),
    ...(args.params.quietReport ? { quietReport: args.params.quietReport } : {}),
    ...(requestedConfiguration ? { requestedConfiguration } : {}),
    ...(resolvedSelection ? { resolvedSelection } : {}),
  };

  if (requestBoundRunId) {
    const existing = args.runs.get(requestBoundRunId);
    if (existing) {
      await args.params.projectLaunchContext?.disposeNativeOperation?.().catch(() => {});
      return projectExistingExecutionRunStartResult(existing);
    }
  }

  const pendingBackend: { runtime: ExecutionRunHostRuntime | null } = { runtime: null };
  let registeredController: ExecutionRunController | null = null;
  let inputFinalizationFailed = false;
  let retainedInitialPendingCustodyAttempted = false;
  let retainedInitialPendingCustodyOutcomeUnknown = false;
  const notifyParentOnCompletion = resolveExecutionRunNotifyParent(args.params);
  let nativeForkOpened = false;
  let sideQuestionReplaySeed: string | undefined;
  const prepareSideQuestionReplay = async () => {
    sideQuestionReplaySeed = await args.resolveSideQuestionReplaySeed?.(args.params, executionAuthorization ?? readRunRequesterAuthorization(ingress));
  };
  const sideQuestionNativeFork = sideQuestion
    ? args.resolveSideQuestionNativeFork?.(args.params, parent, {
      onOpened: () => { nativeForkOpened = true; },
      prepareReplay: prepareSideQuestionReplay,
    })
    : undefined;

  let savedTask: void | SavedDelegatedRunTask = undefined;
  if (args.saveAndTakeTask) {
    savedTask = await args.saveAndTakeTask(runId);
    // The Account mutation yielded. A matching request may now own this Run.
    const existing = args.runs.get(runId);
    if (existing) {
      await args.params.projectLaunchContext?.disposeNativeOperation?.().catch(() => {});
      return projectExistingExecutionRunStartResult(existing);
    }
  }
  try {
    if (args.params.intent === 'scm_commit_message') {
      args.budgetRegistry?.tryAcquireOneShotTask(runId, 'scm_commit_message', args.params.requesterWorkAttributionV1);
    } else if (task !== undefined) {
      args.budgetRegistry?.tryAcquireOneShotTask(runId, 'background_task', args.params.requesterWorkAttributionV1);
    } else {
      args.budgetRegistry?.tryAcquireExecutionRun(runId, args.params.intent, args.params.requesterWorkAttributionV1);
    }
    const display = args.params.display;
    let title = display?.title ?? args.params.startedCrewRow?.title;
    // A Review, a voice chat and Happier's own tasks are named by their kind of work, in the reader's language.
    if (title === undefined && !readExecutionRunOwnTaskIdV1(args.params)
      && ['agent', 'delegate', 'plan', 'side_question', 'task'].includes(args.params.intent)) {
      // Mask before picking a line or clipping so neither can expose part of a registered secret.
      title = clipExecutionRunTitle(redactTranscriptSecrets(authoredJob ?? '').split(/\r\n|[\n\r\u2028\u2029]/u, 1)[0] ?? '');
      if (!title) {
        const target = args.params.runnerAgentTarget ?? args.params.backendTarget;
        const agentId = resolveExecutionRunRuntimeBackendId(target);
        const agent = readExecutionRunAgentDefinition(target, args.contributions ?? readAgentCatalogSnapshot({ agentId }));
        title = clipExecutionRunTitle(readAgentContributionDisplayTitle(agent, agentId) ?? agentId);
      }
    }
    args.runs.set(runId, {
      ...runStart,
      ...(savedTask ? { settleSavedTask: savedTask.settleSavedTask } : {}),
      ...(args.params.retentionPolicy === 'resumable' && savedTask?.savedTaskAdmission
        ? { savedTaskAdmission: savedTask.savedTaskAdmission } : {}),
      ...(args.params.guestWorkKey ? { guestWorkKey: args.params.guestWorkKey } : {}),
      ...(args.params.actionInvocation ? { actionInvocation: args.params.actionInvocation } : {}),
      ...(executionAuthorization ? { executionAuthorization } : {}),
      ...(args.params.nativeRequester !== undefined ? { nativeRequester: args.params.nativeRequester } : {}),
      ...(readScmComparisonOperations() ? { scmComparisonOperations: readScmComparisonOperations() } : {}),
      ...(args.params.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: args.params.requesterWorkAttributionV1 } : {}),
      ...(args.broughtStartContent ? { broughtStartContent: args.broughtStartContent } : {}),
      ...(args.params.installedReviewCustody ? { installedReviewCustody: args.params.installedReviewCustody } : {}),
      ...(args.params.attachedReviewUsesRunSignIns !== undefined
        ? { attachedReviewUsesRunSignIns: args.params.attachedReviewUsesRunSignIns } : {}),
      ...(args.params.requesterReviewPorts ? { requesterReviewPorts: args.params.requesterReviewPorts } : {}),
      sessionId: args.params.sessionId,
      ...(args.params.workerUpdateParentRunId ? { parentRunId: args.params.workerUpdateParentRunId } : {}),
      ...(args.params.workflowRunId ? {
        originWorkflowRunId: args.params.workflowRunId,
        workflowUsage: createExactTurnUsageAccumulator(),
        ...(args.params.workflowOwnsRunFailure ? { workflowOwnsRunFailure: args.params.workflowOwnsRunFailure } : {}),
      } : {}),
      ...(args.params.workflowOriginSessionId ? { workflowOriginSessionId: args.params.workflowOriginSessionId } : {}),
      ...(args.params.personStarterAccountId ? { personStarterAccountId: args.params.personStarterAccountId } : {}),
      ...(args.params.admittedAccountId !== undefined ? { admittedAccountId: args.params.admittedAccountId } : {}),
      ...(args.params.admittedWithoutAccount ? { admittedWithoutAccount: args.params.admittedWithoutAccount } : {}),
      depth,
      intent: args.params.intent,
      ...(args.params.roleId ? { roleId: args.params.roleId } : {}),
      ...(launchProfileId ? { launchProfileId, ...(launchProfileRevision ? { launchProfileRevision } : {}) } : {}),
      ...(profileId ? { profileId } : {}),
      ...(args.params.profileSourceCustody
        ? { profileSourceCustody: args.params.profileSourceCustody }
        : {}),
      backendTarget: args.params.backendTarget,
      backendId,
      instructions: args.params.instructions ?? '',
      ...(args.authoredInstructions !== undefined ? { authoredInstructions: args.authoredInstructions } : {}),
      ...(args.authoredWorkingFolder ? { authoredWorkingFolder: args.authoredWorkingFolder } : {}),
      ...(args.authoredConnectedServiceIds?.length ? { authoredConnectedServiceIds: args.authoredConnectedServiceIds } : {}),
      ...(typeof args.params.intentInput !== 'undefined' ? { intentInput: args.params.intentInput } : {}),
      ...(display || title !== undefined ? { display: { ...display, ...(title !== undefined ? { title } : {}) } } : {}),
      permissionMode: args.params.permissionMode,
      approvalProfileId: args.params.approvalProfileId ?? null,
      approvalProfileTeamOrGroupDerived: args.params.approvalProfileTeamOrGroupDerived === true,
      workspaceWrites: args.params.workspaceWrites,
      retentionPolicy: args.params.retentionPolicy,
      runClass: args.params.runClass,
      ioMode: args.params.ioMode,
      notifyParentOnCompletion,
      ...(args.params.runReportPolicy ? { runReportPolicy: args.params.runReportPolicy } : {}),
      ...(runtimeSettings ? { runtimeSettings } : {}),
      ...(Object.keys(launch).length > 0 ? { launch } : {}),
      status: 'running',
      startedAtMs,
      resumeHandle: null,
    });
    const publishDetachedRunTranscript = args.readDetachedTranscriptPublisher?.(
      args.runs.get(runId)!, profile, args.params.projectLaunchContext,
    );
    const sendAcp: ExecutionRunTranscriptPublisher = publishDetachedRunTranscript ?? (pageOutput.writesSteps ? args.sendAcp : async () => {});
    args.onPublicStateUpdated?.(runId);

    // Checkpoint the admitted launch and publish its machine marker before provider effects.
    await writeExecutionRunActivityMarker({
      runId,
      nowMs: args.getNowMs(),
      opts: { force: true, initialSelection: { requestedConfiguration, resolvedSelection } },
      runs: args.runs,
      controllers: args.controllers,
      enqueueMarkerWrite: args.enqueueMarkerWrite,
    });
    if (args.runs.get(runId)?.status !== 'running') {
      await args.params.projectLaunchContext?.disposeNativeOperation?.().catch(() => {});
      return startResult;
    }

    const inputText = args.authoredInstructions ?? args.params.instructions;
    if (args.params.initialInput?.kind !== 'deferred_session_pending' && inputText?.trim()) {
      await publishDetachedRunTranscript?.publishInput({
        localId: resolveExecutionRunInitialInputLocalId(runId, args.params.localInputId),
        text: inputText,
        actor: args.params.inputActor,
      });
    }

    const workflowObservation = args.params.workflowObservationSink && args.params.localInputId ? {
      workflowRunId: args.params.workflowObservationSink.workflowRunId,
      localInputId: args.params.localInputId,
      sink: args.params.workflowObservationSink,
      usage: createExactTurnUsageAccumulator(),
    } : undefined;
    let preparedBackend: Readonly<{
      backend: ExecutionRunHostRuntime;
      controller: ExecutionRunBackendController;
      start: ExecutionRunBackendStartContext;
    }> | undefined;
    const prepareBackendRuntime = () => {
      if (preparedBackend) return preparedBackend;
      let ctrl: ExecutionRunBackendController | null = null;
      let backendStartContext!: ExecutionRunBackendStartContext;
      const heldChildJobs = args.params.runClass === 'bounded' && process.platform === 'linux'
        ? createExecutionRunHeldChildJobs(controllerOccurrenceId)
        : undefined;
      const backend = args.createRuntime({
        runId,
        ...(backgroundTaskDirect ? { backgroundTaskDirect: true } : {}),
        controllerOccurrenceId,
        callId,
        sidechainId,
        backendId,
        backendTarget: args.params.backendTarget,
        ...(args.params.runnerAgentTarget ? { runnerAgentTarget: args.params.runnerAgentTarget } : {}),
        permissionMode: args.params.permissionMode,
        modelSelectionSource: childSelection.modelSelectionSource,
        ...(childSelection.providerConnectedServices ? { providerConnectedServices: childSelection.providerConnectedServices } : {}),
        workspaceWrites: args.params.workspaceWrites,
        workflowTriggerAsk: args.params.workflowTriggerAsk,
        ...(args.params.causalPermissionAuthority
          ? { causalPermissionAuthority: args.params.causalPermissionAuthority }
          : {}),
        ...(args.params.actionRequestAttributionV1 ? { actionRequestAttributionV1: args.params.actionRequestAttributionV1 } : {}),
        ...(typeof args.params.modelId === 'string' && args.params.modelId.trim().length > 0
          ? { modelId: args.params.modelId }
          : {}),
        ...(args.params.modelSelection
          ? { modelSelection: args.params.modelSelection }
          : {}),
        ...(args.params.teamCredentialModel
          ? { teamCredentialModel: args.params.teamCredentialModel }
          : {}),
        ...(args.params.sessionConfigOptionOverrides
          ? { sessionConfigOptionOverrides: args.params.sessionConfigOptionOverrides }
          : {}),
        ...(args.params.secretReferenceOverlay
          ? { secretReferenceOverlay: args.params.secretReferenceOverlay }
          : {}),
        ...(initialSecretReferenceEnvironment
          ? { secretReferenceEnvironment: initialSecretReferenceEnvironment }
          : {}),
        accountSettings: args.params.accountSettings ?? null,
        ...(args.params.connectedServices !== undefined
          ? { connectedServices: args.params.connectedServices }
          : {}),
        ...(args.params.connectedServicesDefaultServiceIds && args.params.connectedServicesDefaultServiceIds.length > 0
          ? { connectedServicesDefaultServiceIds: args.params.connectedServicesDefaultServiceIds }
          : {}),
        ...(projectContext ? { projectContext } : {}),
        start: backendStartContext = {
          ...(launch.agentAccountSettings ? { agentAccountSettings: launch.agentAccountSettings } : {}),
          ...startParams,
          ...(publishDetachedRunTranscript ? { publishDetachedRunTranscript } : {}),
          ...(heldChildJobs ? { prepareHeldChildJobEnvironment: heldChildJobs.prepareEnvironment } : {}),
          ...(args.params.workflowRunId ? { recordWorkflowImageConsumption: (localInputId: string, count: number) => {
            const turn = ctrl?.currentInputTurn;
            if (ctrl && turn?.inputIds.includes(localInputId)) {
              ctrl.currentInputTurn = { ...turn, consumedWorkflowImageCount: count };
            }
          } } : {}),
          ...(args.params.workflowRunId ? { readWorkflowInputImages: (localInputId: string) => {
            const binding = ctrl?.workflowObservation;
            return binding?.localInputId === localInputId ? binding.sink.openInputImages : undefined;
          } } : {}),
          ...(sideQuestionNativeFork ? { sideQuestionNativeFork } : {}),
          ...(usesStructuredOutputHint ? {
            readSelectedModelStructuredOutputSupport: admittedNativeSchemaSupport === undefined
              ? (signal: AbortSignal) => readExecutionRunSelectedModelStructuredOutputSupport({ ...args.params, profile, signal, optionalCatalog: true })
              : async () => admittedNativeSchemaSupport ?? false,
          } : {}),
          profileId: profileId ?? undefined,
          ...(startProfileSourceCustody
            ? { profileSourceCustody: startProfileSourceCustody }
            : {}),
          ...(workflowObservation ? { workflowUsageBound: true as const } : {}),
          observeWorkflowUsage: ({ turnId, observationId, observation }) => {
            const current = ctrl;
            args.runs.get(runId)?.workflowUsage?.observe(observation, observationId);
            if (sideQuestion && observation.modelId && observation.source !== 'derived_estimate') {
              const run = args.runs.get(runId);
              const meta = run?.structuredMeta;
              const engine = run?.effectiveEngine;
              if (run && meta?.kind === 'side_question.v1' && engine && engine.modelId !== observation.modelId) {
                const effectiveEngine = { ...engine, modelId: observation.modelId };
                args.runs.set(runId, { ...run, effectiveEngine, structuredMeta: {
                  ...meta, payload: { ...readRecord(meta.payload), ...effectiveEngine },
                } });
              }
            }
            const binding = current?.workflowObservation;
            const inputTurn = current?.currentInputTurn;
            if (!current || !binding || !inputTurn) return;
            if (!inputTurn.inputIds.includes(binding.localInputId)) return;
            if (turnId !== null && turnId !== inputTurn.turnId) return;
            binding.usage.observe(observation, observationId);
            const usage = binding.usage.current();
            if (!usage) return;
            current.pendingHostBarrier = appendExecutionRunControllerHostBarrier(
              current,
              () => binding.sink.commit({
                kind: 'usage',
                runId,
                localInputId: binding.localInputId,
                usage,
              }),
              () => args.onPublicStateUpdated?.(runId),
            );
          },
        },
      });
      pendingBackend.runtime = backend;
      let resolveTerminal!: () => void;
      const terminalPromise = new Promise<void>((resolve) => {
        resolveTerminal = resolve;
      });
      ctrl = {
        kind: 'backend',
        ...(args.params.workflowRunId && args.params.projectLaunchContext?.ingress?.requesterSessionBootstrap
          ? { requesterSessionBootstrap: args.params.projectLaunchContext.ingress.requesterSessionBootstrap } : {}),
        ...(workflowReviewBootstrap ? { claimedWorkflowRequester: workflowReviewBootstrap } : {}),
        ...(args.profileCatalog ? { profileCatalog: args.profileCatalog } : {}),
        ...(args.params.workflowRunId ? { workflowRunId: args.params.workflowRunId } : {}),
        ...(args.params.workflowScope ? { workflowScope: args.params.workflowScope } : {}),
        controllerOccurrenceId,
        backend,
        backendSupportsResume: false,
        runtimeId: null,
        buffer: '',
        sidechainStreamBuffer: '',
        sidechainStreamKey: '',
        streamWriter:
          args.streamedTranscriptSession && pageOutput.streamsAnswer
            ? createStreamedTranscriptWriter({
                provider: args.parentProvider,
                session: args.streamedTranscriptSession,
              })
            : null,
        cancelled: false,
        turnCount: 0,
        turnEpoch: 0,
        turnInFlight: false,
        initialInputPending: args.params.initialInput?.kind !== 'deferred_session_pending'
          && Boolean(args.params.instructions?.trim()),
        turnCancelReason: null,
        turnCancelEpoch: null,
        admittedLiveInterventions: [],
        admittedLiveInterventionsSignal: null,
        lastMarkerWriteAtMs: 0,
        failureSignal: failureSignal(),
        pendingHostBarrier: Promise.resolve(),
        ...(heldChildJobs ? { heldChildJobs } : {}),
        ...(workflowObservation ? { workflowObservation } : {}),
        terminalPromise,
        resolveTerminal,
      };
      args.controllers.set(runId, ctrl);
      registeredController = ctrl;
      pendingBackend.runtime = null;
      const releaseOccurrence = args.registerRunOccurrence?.({ runId, sidechainId, controller: ctrl });
      if (releaseOccurrence) ctrl.releaseSessionInputAttachment = async () => releaseOccurrence();
      preparedBackend = { backend, controller: ctrl, start: backendStartContext };
      return preparedBackend;
    };

    const publishStartedRun = async (): Promise<boolean> => {
      // Materialize the prepared run in transcript (tool-call).
      if (shouldPublishExecutionRunTranscriptMarker(profile, args.params)) {
        await args.sendAcp(args.parentProvider, buildExecutionRunTranscriptCall({ ...args.runs.get(runId)!, requestedConfiguration, resolvedSelection }));
        if (args.runs.get(runId)?.status !== 'running') return false;
      }

      const initialPublication = args.params.runClass === 'bounded'
        ? await profile.onStarted?.({ start: args.runs.get(runId)!, rawText: '', finishedAtMs: args.getNowMs() }) : null;
      if (args.runs.get(runId)?.status !== 'running') return false;
      if (initialPublication) {
        const finishedAtMs = args.getNowMs();
        const status = initialPublication.status;
        await args.finishRun(
          runId,
          {
            status,
            summary: initialPublication.summary,
            finishedAtMs,
            ...(status === 'failed'
              ? { error: { code: 'cached_diff_summary_failed', message: 'Cached diff summary failure restored.' } }
              : {}),
          },
          { output: initialPublication.toolResultOutput, meta: initialPublication.toolResultMeta },
          initialPublication.structuredMeta,
        );
        return false;
      }
      return true;
    };
    if (!args.finalizeStartParamsForRuntime && !await publishStartedRun()) return startResult;

    if (args.params.intent === 'voice_agent' && args.params.ioMode === 'streaming') {
      let resolveTerminal!: () => void;
      const terminalPromise = new Promise<void>((resolve) => {
        resolveTerminal = resolve;
      });

      const epochRaw = Number(args.params.transcript?.epoch ?? 0);
      const epoch = Number.isFinite(epochRaw) && epochRaw >= 0 ? Math.floor(epochRaw) : 0;
      const persistenceMode = args.params.transcript?.persistenceMode === 'persistent' ? 'persistent' : 'ephemeral';

      const permissionIntent = permissionMode(args.params.permissionMode);
      const initialContext = [String(args.params.initialContext ?? '').trim(), String(args.params.instructions ?? '').trim()]
        .filter((t) => t.length > 0)
        .join('\n\n');

      const chatModelId = normalizeVoiceAgentModelId(args.params.chatModelId);
      const commitModelId = normalizeVoiceAgentModelId(args.params.commitModelId);
      const voiceIntentInput = ExecutionRunVoiceAgentIntentInputV1Schema.safeParse(args.params.intentInput ?? {});
      if (!voiceIntentInput.success) {
        throw new VoiceAgentError('VOICE_AGENT_START_FAILED', 'Invalid Voice Agent intent input');
      }
      const chatModelSelection = args.params.modelSelection;
      const commitModelSelection = voiceIntentInput.data.commitModelSelection;
      const chatTeamCredentialModel = childSelection.teamCredentialModel;
      const commitTeamCredentialModel = voiceCommit?.teamCredentialModel;
      const voicePolicy = voiceIntentInput.data.voicePolicy;
      const commitIsolation = args.params.commitIsolation === true;
      const idleTtlSeconds = typeof args.params.idleTtlSeconds === 'number' ? args.params.idleTtlSeconds : 600;
      const initialContextMode = args.params.initialContextMode === 'first_turn' ? 'first_turn' : 'bootstrap';
      const verbosity = args.params.verbosity === 'balanced' ? 'balanced' : 'short';
      const bootstrapMode = args.params.bootstrapMode === 'ready_handshake' ? 'ready_handshake' : 'none';
      const bootstrapTimeoutMs =
        typeof args.params.bootstrapTimeoutMs === 'number' && Number.isFinite(args.params.bootstrapTimeoutMs) && args.params.bootstrapTimeoutMs > 0
          ? Math.floor(args.params.bootstrapTimeoutMs)
          : undefined;
      const disabledActionIds = Array.isArray(args.params.disabledActionIds)
        ? args.params.disabledActionIds.map((value) => String(value ?? '').trim()).filter(Boolean)
        : [];

      // Register the accepted Voice run before entering provider provisioning.
      // VoiceAgentManager claims the same stable id synchronously, so stop can
      // reach that exact start occurrence while provision/READY awaits are live.
      const ctrl: ExecutionRunVoiceAgentController = {
        kind: 'voice_agent',
        ...(args.profileCatalog ? { profileCatalog: args.profileCatalog } : {}),
        controllerOccurrenceId,
        voiceAgentId: runId,
        cancelled: false,
        lastMarkerWriteAtMs: 0,
        terminalPromise,
        resolveTerminal,
        transcript: { persistenceMode, epoch },
        externalStreamIdByInternal: new Map(),
        internalStreamIdByExternal: new Map(),
        pendingTranscriptTurnByExternalStreamId: new Map(),
        terminalReadByExternalStreamId: new Map(),
        readInFlightByExternalStreamId: new Map(),
      };
      args.controllers.set(runId, ctrl);
      registeredController = ctrl;
      const releaseOccurrence = args.registerRunOccurrence?.({ runId, sidechainId, controller: ctrl });
      if (releaseOccurrence) ctrl.releaseSessionInputAttachment = async () => releaseOccurrence();

      const startedVoice = await args.voiceAgentManager.start({
        voiceAgentId: runId,
        backendTarget: args.params.backendTarget,
        ...(profileId ? { profileId } : {}),
        ...(args.params.connectedServices !== undefined ? { connectedServices: args.params.connectedServices } : {}),
        ...(voiceCommit?.connectedServices !== undefined ? { commitConnectedServices: voiceCommit.connectedServices } : {}),
        contextSessionId: args.params.sessionId,
        chatModelId,
        commitModelId,
        ...(chatModelSelection ? { chatModelSelection } : {}),
        ...(commitModelSelection ? { commitModelSelection } : {}),
        ...(chatTeamCredentialModel ? { chatTeamCredentialModel } : {}),
        ...(commitTeamCredentialModel ? { commitTeamCredentialModel } : {}),
        ...(args.params.sessionConfigOptionOverrides
          ? { sessionConfigOptionOverrides: args.params.sessionConfigOptionOverrides }
          : {}),
        commitIsolation,
        permissionIntent,
        idleTtlSeconds,
        initialContext,
        initialContextMode,
        ...(voicePolicy ? { voicePolicy } : {}),
        verbosity,
        bootstrapMode,
        ...(typeof bootstrapTimeoutMs === 'number' ? { bootstrapTimeoutMs } : {}),
        disabledActionIds,
      }, {
        actionTransport: supportsExecutionRunNativeFunctionTools(args.params.backendTarget, args.contributions) ? 'native' : 'mcp',
        ...(args.params.signal ? { signal: args.params.signal } : {}),
        readHistoryContextWindowTokens: async ({ runtime, signal }) => {
          const selection = childSelection;
          if (selection && usesExecutionRunProviderModel(selection)) {
            return runtime.readModelContextWindowTokens?.();
          }
          return (await readExecutionRunOfferedModel({
            ...args.params,
            modelId: chatModelId,
            modelSelection: selection?.modelSelection,
            teamCredentialModel: selection?.teamCredentialModel,
            connectedServices: selection?.connectedServices,
            signal,
          }))?.contextWindowTokens;
        },
        createRuntime: ({
          backendTarget,
          backendId: runtimeBackendId,
          modelId,
          modelSelection,
          teamCredentialModel,
          modelRole,
          sessionConfigOptionOverrides,
          permissionIntent,
          start,
          connectedServices,
          functionTools,
        }) => {
          const roleSelection = modelRole === 'chat' ? childSelection : modelRole === 'commit' ? voiceCommit : null;
          try {
            return args.createRuntime({
              ...(functionTools ? { functionTools } : {}),
              runId,
              controllerOccurrenceId,
              backendId: runtimeBackendId,
              backendTarget,
              modelId,
              modelSelectionSource: roleSelection?.modelId ? roleSelection.modelSelectionSource : 'inherited',
              ...(roleSelection?.providerConnectedServices ? { providerConnectedServices: roleSelection.providerConnectedServices } : {}),
              ...(modelRole === 'chat' && roleSelection && usesExecutionRunProviderModel(roleSelection)
                ? { backgroundTaskDirect: 'voice_auto' as const } : {}),
              ...(modelSelection ? { modelSelection } : {}),
              ...(teamCredentialModel ? { teamCredentialModel } : {}),
              ...(sessionConfigOptionOverrides ? { sessionConfigOptionOverrides } : {}),
              ...(args.params.secretReferenceOverlay
                ? { secretReferenceOverlay: args.params.secretReferenceOverlay }
                : {}),
              ...(initialSecretReferenceEnvironment
                ? { secretReferenceEnvironment: initialSecretReferenceEnvironment }
                : {}),
              permissionMode: permissionIntent,
              accountSettings: args.params.accountSettings ?? null,
              workspaceWrites: args.params.workspaceWrites,
              ...(args.params.causalPermissionAuthority
                ? { causalPermissionAuthority: args.params.causalPermissionAuthority }
                : {}),
              ...(args.params.actionRequestAttributionV1 ? { actionRequestAttributionV1: args.params.actionRequestAttributionV1 } : {}),
              ...(projectContext ? { projectContext } : {}),
              start: {
                ...startParams,
                profileId: profileId ?? undefined,
                ...(startProfileSourceCustody
                  ? { profileSourceCustody: startProfileSourceCustody }
                  : {}),
                ...(start ?? {}),
              },
              ...(connectedServices !== undefined ? { connectedServices } : {}),
            });
          } catch (error) {
            throw toVoiceAgentStartError(error, runtimeBackendId, 'voice agent backend unavailable', 'VOICE_AGENT_UNSUPPORTED');
          }
        },
      });
      const existing = args.runs.get(runId);
      if (
        existing?.status !== 'running'
        || !isExecutionRunControllerCurrent({ runId, controller: ctrl, controllers: args.controllers })
      ) {
        try {
          await args.voiceAgentManager.stop({ voiceAgentId: startedVoice.voiceAgentId });
        } catch {
          // best effort
        }
        return startResult;
      }

      const resumeHandle = args.voiceAgentManager.getResumeHandle(startedVoice.voiceAgentId);
      const readyRun: ExecutionRunState = {
        ...existing,
        resumeHandle: resumeHandle ?? existing.resumeHandle ?? null,
        voiceAgentConfig: {
          ...(profileId ? { profileId } : {}),
          chatModelId,
          commitModelId,
          ...(chatModelSelection ? { chatModelSelection } : {}),
          ...(commitModelSelection ? { commitModelSelection } : {}),
          ...(chatTeamCredentialModel ? { chatTeamCredentialModel } : {}),
          ...(commitTeamCredentialModel ? { commitTeamCredentialModel } : {}),
          ...(voiceCommit?.connectedServices !== undefined ? { commitConnectedServices: voiceCommit.connectedServices } : {}),
          commitIsolation,
          permissionIntent,
          idleTtlSeconds,
          initialContext,
          initialContextMode,
          ...(voicePolicy ? { voicePolicy } : {}),
          verbosity,
          ...(typeof bootstrapTimeoutMs === 'number' ? { bootstrapTimeoutMs } : {}),
          disabledActionIds,
          transcript: { persistenceMode, epoch },
        },
      };
      args.runs.set(runId, readyRun);

      const retained = await args.writeActivityMarker(runId, args.getNowMs(), { force: true }).then(() => true, () => false);
      const current = args.runs.get(runId);
      const stillRunning = current?.status === 'running'
        && isExecutionRunControllerCurrent({ runId, controller: ctrl, controllers: args.controllers });
      if (stillRunning) {
        args.onPublicStateUpdated?.(runId, retained && current === readyRun ? { alreadyRetained: true } : undefined);
      }
      const voiceReady = stillRunning && current.sessionId
        ? { resumeHandle: current.resumeHandle ?? null, ...(voicePolicy ? { voicePolicy } : {}) }
        : undefined;
      const voiceImageDestination = stillRunning ? args.voiceAgentManager.getImageDestination(startedVoice.voiceAgentId) : undefined;
      return {
        ...startResult,
        ...(voiceImageDestination ? { voiceImageDestination } : {}),
        ...(startedVoice.preparedInstructionsFor ? { preparedInstructionsFor: startedVoice.preparedInstructionsFor } : {}),
        ...(voiceReady ? { voiceReady } : {}),
      };
    }

    if (args.finalizeStartParamsForRuntime) {
      let finalized: ExecutionRunManagerStartParams;
      try {
        finalized = await args.finalizeStartParamsForRuntime(args.params, () => prepareBackendRuntime().backend, runId);
      } catch (error) {
        inputFinalizationFailed = true;
        throw error;
      }
      const prepared = preparedBackend;
      if ((prepared && !isExecutionRunControllerCurrent({ runId, controller: prepared.controller, controllers: args.controllers }))
        || args.runs.get(runId)?.status !== 'running') {
        if (prepared) await settleExecutionRunController({ runId, controller: prepared.controller, controllers: args.controllers });
        return startResult;
      }
      // Native adapters retain this exact start context. Only input fields may
      // change after policy, working directory and context were prepared.
      const inputPatch = { instructions: finalized.instructions, intentInput: finalized.intentInput };
      args = { ...args, params: { ...args.params, ...inputPatch } };
      Object.assign(startParams, inputPatch);
      if (prepared) Object.assign(prepared.start, inputPatch);
      const current = args.runs.get(runId)!;
      args.runs.set(runId, { ...current, instructions: finalized.instructions ?? '', intentInput: finalized.intentInput });
      if (prepared) prepared.controller.initialInputPending = args.params.initialInput?.kind !== 'deferred_session_pending'
        && Boolean(args.params.instructions?.trim());
      args.onPublicStateUpdated?.(runId);
      await args.writeActivityMarker(runId, args.getNowMs(), { force: true, checkpointOnly: true });
      if ((prepared && !isExecutionRunControllerCurrent({ runId, controller: prepared.controller, controllers: args.controllers }))
        || args.runs.get(runId)?.status !== 'running' || !await publishStartedRun()) {
        if (prepared) await settleExecutionRunController({ runId, controller: prepared.controller, controllers: args.controllers });
        return startResult;
      }
    }
    const { backend, controller: ctrl } = prepareBackendRuntime();
    const resumeHandle = args.params.retentionPolicy === 'resumable' ? args.params.resumeHandle : undefined;
    const resumeRuntimeId = resumeHandle?.kind === 'provider_session.v1'
      && areExecutionRunBackendTargetsEqual(resumeHandle.backendTarget, args.params.backendTarget)
      ? resumeHandle.providerSessionId : null;
    const provisionSelectedRuntime = (supportsInitialResume: boolean) => {
      if (resumeRuntimeId && !supportsInitialResume) {
        throw createExecutionRunCodedError('execution_run_not_allowed', 'Backend does not support resume');
      }
      return backend.provisionRuntime(resumeRuntimeId ? { resumeRuntimeId } : undefined);
    };
    // A lazy host runtime may have to spawn/connect to the native backend before it can
    // answer its resume capabilities. The run is already accepted and registered, so keep
    // that optional discovery inside controller-owned provisioning instead of withholding
    // the recovery handle from the caller.
    const backendReadinessPromise = (async (): Promise<Readonly<{
      backendSupportsResume: boolean;
      backendSupportsInitialResume: boolean;
    }> | null> => {
        const supportsInitialResume = await backend.readResumeSupport(resumeRuntimeId ? { required: true } : undefined);
        const supportsResume = args.params.runClass === 'long_lived'
          ? await backend.readResumeSupport({ captureReplay: true })
          : supportsInitialResume;
        if (!isExecutionRunControllerCurrent({ runId, controller: ctrl, controllers: args.controllers })) {
          await settleExecutionRunController({ runId, controller: ctrl, controllers: args.controllers });
          return null;
        }
        ctrl.backendSupportsResume = supportsResume;

        const onMessage = createExecutionRunControllerMessageHandler({
          ctrl,
          runId,
          sidechainId,
          computeSidechainStreamText,
          sendAcp,
          liveTranscript: pageOutput.writesSteps ? args.streamedTranscriptSession : null,
          parentProvider: args.parentProvider,
          runs: args.runs,
          backendSupportsResume: supportsResume,
          writeActivityMarker: args.writeActivityMarker,
          getNowMs: args.getNowMs,
          getPermissionRequestStore: args.getPermissionRequestStore,
          onPublicStateUpdated: args.onPublicStateUpdated,
        });

        backend.subscribeMessages(onMessage);
        return {
          backendSupportsResume: supportsResume,
          backendSupportsInitialResume: supportsInitialResume,
        };
      })();
    // Synchronous retained-input custody may still reject the start call before the
    // controller-owned provisioning branch consumes readiness. Observe that concurrent
    // rejection immediately; the owning branch still awaits and handles the same promise.
    void backendReadinessPromise.catch(() => undefined);

    if (args.params.runClass === 'bounded') {
      // Provision the backend session and run kickoff asynchronously so the caller can dismiss
      // the UI draft card immediately after the SubAgentRun tool-call is injected.
      const provisioningPromise = (async () => {
        try {
          const readiness = await backendReadinessPromise;
          if (!readiness) return;
          const { backendSupportsResume, backendSupportsInitialResume } = readiness;
          if (sideQuestion && !sideQuestionNativeFork) {
            await prepareSideQuestionReplay();
            if (!isExecutionRunControllerCurrent({ runId, controller: ctrl, controllers: args.controllers })) return;
          }
          const { runtimeId } = await provisionSelectedRuntime(backendSupportsInitialResume);

          // Stop may settle and remove this controller while backend provisioning is still in
          // flight. A runtime that appears afterwards must not receive the queued prompt or escape
          // the stopped run's lifecycle.
          if (await retireProvisionedRuntimeWithoutDispatch({
            runId,
            runtimeId,
            controller: ctrl,
            controllers: args.controllers,
          })) {
            return;
          }
          ctrl.runtimeId = runtimeId;

          const run = args.runs.get(runId);
          if (sideQuestion && (!run || run.status !== 'running' || ctrl.cancelled)) return;
          const providerSessionId = readBackendResumableRuntimeId(ctrl, run?.resumeHandle);
          const resumeHandle = args.params.retentionPolicy === 'resumable' && backendSupportsResume && providerSessionId
            ? { kind: 'provider_session.v1' as const, backendTarget: readBackendTargetRefV2(args.params.backendTarget), providerSessionId }
            : undefined;
          if (run && (resumeHandle || sideQuestion)) {
            args.runs.set(runId, {
              ...run,
              ...(resumeHandle ? { resumeHandle } : {}),
              ...(sideQuestion ? {
                structuredMeta: {
                  kind: 'side_question.v1',
                  payload: {
                    contextMode: nativeForkOpened ? 'native_fork' : sideQuestionReplaySeed ? 'replay' : 'none',
                    ...run.effectiveEngine,
                  },
                },
              } : {}),
            });
            if (resumeHandle) void args.writeActivityMarker(runId, args.getNowMs(), { force: true }).catch(() => {});
            args.onPublicStateUpdated?.(runId);
          }
          void args
            .executeBoundedRun({ runId, callId, sidechainId, startedAtMs, params: {
              ...startParams,
              ...(sideQuestionReplaySeed ? { sideQuestionReplaySeed } : {}),
              ...(startProfileSourceCustody ? { profileSourceCustody: startProfileSourceCustody } : {}),
            } })
            .finally(async () => {
              // Converge with stop/disposal even if executeBoundedRun throws before its own settlement.
              await settleExecutionRunController({ runId, controller: ctrl, controllers: args.controllers });
            });
        } catch (e: unknown) {
          const error = { ...projectExecutionRunError(e, { runId }), inputDispatch: 'not_attempted' as const };
          const message = error.message;
          const finishedAtMs = args.getNowMs();
          try {
            await args.finishRun(
              runId,
              { status: 'failed', summary: message, finishedAtMs, error },
              {
                output: {
                  status: 'failed',
                  summary: message,
                  runId,
                  callId,
                  sidechainId,
                  backendId,
                  intent: args.params.intent,
                  startedAtMs,
                  finishedAtMs,
                  error,
                },
                isError: true,
              },
            );
          } catch {
            // best effort
          }
          await settleExecutionRunController({ runId, controller: ctrl, controllers: args.controllers });
        }
      })();

      ctrl.provisioningPromise = provisioningPromise;
      void provisioningPromise;
      return startResult;
    }

    const initialInstructions = args.params.initialInput?.kind !== 'deferred_session_pending' && typeof args.params.instructions === 'string'
      ? args.params.instructions
      : '';
    const retainedInitialInputLocalId = resolveExecutionRunInitialInputLocalId(runId, args.params.localInputId);
    if (initialInstructions.trim().length > 0) ctrl.initialHostInput = retainedInitialInputLocalId;
    const retainedSessionInputWasKnownAtStart = ctrl.backend.interaction != null && args.params.sessionId != null;
    let retainedInitialPendingCustodyError: unknown;
    let retainedInitialPendingCustodyFailed = false;
    const createRetainedInitialAdmissionError = (
      disposition: Extract<SessionInputAdmissionResultV1, Readonly<{ status: 'rejected' | 'outcomeUnknown' }>>,
    ): Error & { definitiveAdmissionRejection?: true } => Object.assign(
      new Error(`Initial Session input admission ${disposition.status}: ${disposition.code}`),
      disposition.status === 'rejected'
        ? { code: disposition.code, definitiveAdmissionRejection: true as const }
        : { code: disposition.code },
    );
    const recordRetainedInitialPendingOutcomeUnknown = (error: unknown): void => {
      const current = args.runs.get(runId);
      if (!current) return;
      const message = readExecutionRunErrorMessage(error, 'Initial Session input admission outcome is unknown');
      args.runs.set(runId, {
        ...current,
        summary: message,
        error: { code: 'execution_run_initial_input_outcome_unknown', message },
      });
      args.onPublicStateUpdated?.(runId);
    };
    if (initialInstructions.trim().length > 0 && retainedSessionInputWasKnownAtStart) {
      retainedInitialPendingCustodyAttempted = true;
      if (!args.enqueueRetainedRunInitialInput) {
        throw new Error('Canonical target-aware Session input admission is unavailable');
      }
      try {
        const disposition = await args.enqueueRetainedRunInitialInput({
          runId,
          text: initialInstructions,
          localId: retainedInitialInputLocalId,
          requestedAction: { v: 1, kind: 'enqueue' },
        });
        if (disposition.status === 'rejected' || disposition.status === 'outcomeUnknown') {
          throw createRetainedInitialAdmissionError(disposition);
        }
      } catch (error: unknown) {
        if ((error as { definitiveAdmissionRejection?: unknown } | null)?.definitiveAdmissionRejection === true) {
          throw error;
        }
        retainedInitialPendingCustodyFailed = true;
        retainedInitialPendingCustodyOutcomeUnknown = true;
        retainedInitialPendingCustodyError = error;
        recordRetainedInitialPendingOutcomeUnknown(error);
      }
    }
    const provisioningPromise = (async (): Promise<void> => {
      try {
        const readiness = await backendReadinessPromise;
        if (!readiness) return;
        const { backendSupportsResume, backendSupportsInitialResume } = readiness;
        const usesRetainedSessionInput = ctrl.backend.interaction != null && args.params.sessionId != null;
        if (
          initialInstructions.trim().length > 0
          && usesRetainedSessionInput
          && !retainedSessionInputWasKnownAtStart
        ) {
          if (!args.enqueueRetainedRunInitialInput) {
            throw new Error('Canonical target-aware Session input admission is unavailable');
          }
          try {
            const disposition = await args.enqueueRetainedRunInitialInput({
              runId,
              text: initialInstructions,
              localId: retainedInitialInputLocalId,
              requestedAction: { v: 1, kind: 'enqueue' },
            });
            if (disposition.status === 'rejected' || disposition.status === 'outcomeUnknown') {
              throw createRetainedInitialAdmissionError(disposition);
            }
          } catch (error: unknown) {
            if ((error as { definitiveAdmissionRejection?: unknown } | null)?.definitiveAdmissionRejection === true) {
              throw error;
            }
            retainedInitialPendingCustodyOutcomeUnknown = true;
            // The caller already owns the exact run handle, while the Session admission
            // boundary cannot distinguish not-sent from acknowledged-with-lost-response.
            // Keep this occurrence recoverable and surface the ambiguity on its running
            // projection; never start a replacement or terminalize a possibly queued input.
            recordRetainedInitialPendingOutcomeUnknown(error);
          }
        }
        const { runtimeId } = await provisionSelectedRuntime(backendSupportsInitialResume);
        if (await retireProvisionedRuntimeWithoutDispatch({
          runId,
          runtimeId,
          controller: ctrl,
          controllers: args.controllers,
        })) {
          return;
        }
        ctrl.runtimeId = runtimeId;

        // Seed validated saved output before exposing the retained input target.
        // Its first accepted continuation reads this same profile publication.
        if (profile.onStarted) {
          await publishExecutionRunTurn({ runId, turnId: '', rawText: '', started: true,
            finishedAtMs: args.getNowMs(), controller: ctrl, controllers: args.controllers, runs: args.runs,
            profileCatalog: args.profileCatalog, sendAcp, parentProvider: args.parentProvider,
            onPublicStateUpdated: args.onPublicStateUpdated });
        }
        // Saved publication may await disk and transcript transport. Stop can
        // retire this exact occurrence during either await; do not attach a new
        // input consumer or publish resume support after it was retired.
        if (ctrl.cancelled || args.runs.get(runId)?.status !== 'running'
          || !isExecutionRunControllerCurrent({ runId, controller: ctrl, controllers: args.controllers })) return;

        // Only the retained Session-owned occurrence consumes canonical Pending.
        // Detached runs retain the direct execution.run.send boundary below.
        if (usesRetainedSessionInput) {
          const attachment = args.attachRetainedRunSessionInput?.({
            runId,
            sidechainId,
            controller: ctrl,
            ...(initialInstructions.trim().length > 0 ? { firstInput: { localId: retainedInitialInputLocalId,
              ...(args.params.resultContract ? { resultContract: args.params.resultContract } : {}) } } : {}),
          }) ?? null;
          const releaseOccurrence = ctrl.releaseSessionInputAttachment;
          ctrl.releaseSessionInputAttachment = async () => {
            await releaseOccurrence?.();
            await attachment?.release();
          };
          if (initialInstructions.trim().length > 0) {
            const admission = attachment
              ? attachment.awaitInputAdmission(retainedInitialInputLocalId)
              : Promise.resolve('unknown' as const);
            ctrl.initialPendingInputAdmission = admission.then((outcome) => {
              if (outcome !== 'unknown') ctrl.initialInputPending = false;
              if (
                outcome !== 'unknown'
                && isExecutionRunControllerCurrent({
                  runId,
                  controller: ctrl,
                  controllers: args.controllers,
                })
              ) {
                const current = args.runs.get(runId);
                if (current?.error?.code === 'execution_run_initial_input_outcome_unknown') {
                  args.runs.set(runId, {
                    ...current,
                    ...(current.summary === current.error.message ? { summary: undefined } : {}),
                    error: undefined,
                  });
                  args.onPublicStateUpdated?.(runId);
                }
              }
              return outcome;
            });
          }
        }

        if (
          usesRetainedSessionInput
          && initialInstructions.trim().length > 0
          && retainedInitialPendingCustodyOutcomeUnknown
          && args.enqueueRetainedRunInitialInput
        ) {
          try {
            const disposition = await args.enqueueRetainedRunInitialInput({
              runId,
              text: initialInstructions,
              localId: retainedInitialInputLocalId,
              requestedAction: { v: 1, kind: 'enqueue' },
            });
            if (disposition.status === 'rejected') {
              throw createRetainedInitialAdmissionError(disposition);
            }
          } catch (error: unknown) {
            if ((error as { definitiveAdmissionRejection?: unknown } | null)?.definitiveAdmissionRejection === true) {
              throw error;
            }
            // The first ambiguous admission already published the diagnostic.
            // Do not rewrite it after attachment: the exact durable admission
            // barrier may have accepted and cleared it while this idempotent
            // rejoin was awaiting its response.
          }
        }

        if (!isExecutionRunControllerCurrent({ runId, controller: ctrl, controllers: args.controllers })) return;
        const publishResumeHandle = async () => {
          const existing = args.runs.get(runId);
          const providerSessionId = readBackendResumableRuntimeId(ctrl, existing?.resumeHandle);
          if (existing && args.params.retentionPolicy === 'resumable' && backendSupportsResume && providerSessionId) {
            args.runs.set(runId, {
              ...existing,
              resumeHandle: {
                kind: 'provider_session.v1',
                backendTarget: readBackendTargetRefV2(args.params.backendTarget),
                providerSessionId,
              },
            });
            await args.writeActivityMarker(runId, args.getNowMs(), { force: true }).catch(() => {});
          }
        };
        await publishResumeHandle();
        if (!isExecutionRunControllerCurrent({ runId, controller: ctrl, controllers: args.controllers })) return;
        args.onPublicStateUpdated?.(runId);

        if (initialInstructions.trim().length > 0 && !usesRetainedSessionInput) {
          const start = {
            sessionId: args.params.sessionId,
            runId,
            callId,
            sidechainId,
            intent: args.params.intent,
            backendId,
            backendTarget: args.params.backendTarget,
            instructions: initialInstructions,
            ...(args.params.intentInput !== undefined ? { intentInput: args.params.intentInput } : {}),
            ...(args.params.resultContract ? { resultContract: args.params.resultContract } : {}),
            ...(args.params.structuredInput ? { structuredInput: args.params.structuredInput } : {}),
            permissionMode: args.params.permissionMode,
            retentionPolicy: args.params.retentionPolicy,
            runClass: args.params.runClass,
            ioMode: args.params.ioMode,
            startedAtMs,
          } as const;
          // Direct Provider tasks use the Run's admitted input identity even when the caller supplied none.
          const localInputId = backgroundTaskDirect ? retainedInitialInputLocalId : args.params.localInputId;
          const initialInput = {
            message: profile.buildPrompt({ ...start, resultContract: undefined }),
            ...(localInputId ? { localInputId } : {}),
            ...(args.params.resultContract ? { resultContract: args.params.resultContract } : {}),
            ...(args.params.structuredInput ? { structuredInput: args.params.structuredInput } : {}),
            ...(args.params.causalPermissionAuthority
              ? { causalPermissionAuthority: args.params.causalPermissionAuthority }
              : {}),
            ...(args.params.actionRequestAttributionV1 ? { actionRequestAttributionV1: args.params.actionRequestAttributionV1 } : {}),
          };
          let result = await args.send(runId, initialInput);
          const bindings = args.runs.get(runId)?.launch?.connectedServicesRegistration?.connectedServicesBindings;
          if (!result.ok && result.errorCode === EXECUTION_RUN_ACCOUNTS_CHANGED
            && args.params.sessionId === null && !resumeRuntimeId
            && Object.values(bindings?.bindingsByServiceId ?? {}).some(binding =>
              binding.source === 'connected' && binding.selection === 'group')
            && isExecutionRunControllerCurrent({ runId, controller: ctrl, controllers: args.controllers })) {
            // No input reached this occurrence. The startup owns one fresh materialization and admission.
            ctrl.runtimeId = null;
            const { runtimeId } = await backend.provisionRuntime({ refreshConnectedServices: true });
            if (await retireProvisionedRuntimeWithoutDispatch({
              runId, runtimeId, controller: ctrl, controllers: args.controllers,
            })) return;
            ctrl.runtimeId = runtimeId;
            await publishResumeHandle();
            if (!isExecutionRunControllerCurrent({ runId, controller: ctrl, controllers: args.controllers })) return;
            result = await args.send(runId, initialInput);
          }
          // The first answer can finish and the bridge can release this Run while send drains its checkpoint.
          if (!isExecutionRunControllerCurrent({ runId, controller: ctrl, controllers: args.controllers })) return;
          if (!result.ok) {
            if (result.errorCode === 'execution_run_send_outcome_unknown') {
              // The provider effect may already have happened. The long-lived
              // turn owner keeps exact custody until completion, liveness, or
              // explicit stop settles it; terminalizing here would invite a
              // duplicate replacement input.
              return;
            }
            throw Object.assign(new Error(result.error ?? 'Execution Run initial delivery failed'), {
              code: result.errorCode ?? 'execution_run_failed',
              // The typed cause belongs to the failed Run too: the App reads it, not the text.
              ...(result.failureCause ? { failureCause: result.failureCause } : {}),
              ...(result.runtimeIssueV1 ? { runtimeIssueV1: result.runtimeIssueV1 } : {}),
            });
          }
          // Completion can clear the initial input while send awaits its checkpoint.
          if (ctrl.initialInputPending) {
            ctrl.initialInputPending = false;
            args.onPublicStateUpdated?.(runId);
          }
        }
      } catch (error: unknown) {
        if (ctrl.cancelled || !isExecutionRunControllerCurrent({ runId, controller: ctrl, controllers: args.controllers })) {
          await settleExecutionRunController({ runId, controller: ctrl, controllers: args.controllers });
          return;
        }
        const terminalError = projectExecutionRunError(error, { runId });
        const message = terminalError.message;
        const finishedAtMs = args.getNowMs();
        // Start already transferred the detached initial instruction into this
        // owner. Provisioning can fail before send creates a native turn; keep
        // that exact input's terminal refusal rather than losing its custody.
        const current = args.runs.get(runId);
        if (args.params.sessionId === null && args.params.localInputId && current && !current.inputTurns) {
          // Public reads and retained checkpoints project the registered
          // controller until retirement, so its witness must agree too.
          ctrl.inputTurnOccurrenceId = controllerOccurrenceId;
          ctrl.lastInputTurn = { turnId: args.params.localInputId, inputIds: [args.params.localInputId], state: 'failed' };
          args.runs.set(runId, { ...current, inputTurns: { occurrenceId: controllerOccurrenceId,
            last: projectExecutionRunInputTurn(ctrl.lastInputTurn) } });
        }
        try {
          await args.finishRun(
            runId,
            { status: 'failed', summary: message, finishedAtMs, error: terminalError },
            {
              output: {
                status: 'failed',
                summary: message,
                runId,
                callId,
                sidechainId,
                backendId,
                intent: args.params.intent,
                startedAtMs,
                finishedAtMs,
                error: terminalError,
              },
              isError: true,
            },
          );
        } catch {
          // best effort
        }
        await settleExecutionRunController({ runId, controller: ctrl, controllers: args.controllers });
      }
    })();
    ctrl.provisioningPromise = provisioningPromise;
    void provisioningPromise;

    if (retainedInitialPendingCustodyFailed) {
      throw retainedInitialPendingCustodyError;
    }

    return startResult;
  } catch (e: any) {
    if (!args.runs.has(runId)) {
      args.budgetRegistry?.releaseExecutionRun(runId);
      try {
        await savedTask?.settleSavedTask();
      } catch {
        logger.warnLocalFile('[EXECUTION RUN] Task release failed after Start refusal', { runId });
      }
      throw e;
    }
    if (registeredController?.cancelled) {
      await settleExecutionRunController({
        runId,
        controller: registeredController,
        controllers: args.controllers,
      });
      return startResult;
    }
    // The retained Run already exists before its initial canonical Pending
    // admission. An outcome-unknown enqueue must leave that exact Run and
    // durable input identity available for normal observation/rejoin;
    // terminalizing here would turn a lost response into a blocked target and
    // encourage a duplicate Run start. A typed definitive rejection follows
    // normal failure settlement below.
    if (retainedInitialPendingCustodyAttempted && retainedInitialPendingCustodyOutcomeUnknown) {
      throw e;
    }
    args.budgetRegistry?.releaseExecutionRun(runId);
    const error = projectExecutionRunError(e, { runId });
    const message = error.message;
    const finishedAtMs = args.getNowMs();
    try {
      await args.finishRun(
        runId,
        { status: 'failed', summary: message, finishedAtMs, error },
        {
          output: {
            status: 'failed',
            summary: message,
            runId,
            callId,
            sidechainId,
            backendId,
            intent: args.params.intent,
            startedAtMs,
            finishedAtMs,
            error,
          },
          isError: true,
        },
      );
    } catch {
      // best effort
    }
    const ctrl = registeredController;
    if (ctrl) {
      if (ctrl.kind === 'voice_agent') {
        try {
          await args.voiceAgentManager.stop({ voiceAgentId: ctrl.voiceAgentId });
        } catch {
          // best effort
        }
      }
      await settleExecutionRunController({ runId, controller: ctrl, controllers: args.controllers });
    } else if (pendingBackend.runtime) {
      try {
        await pendingBackend.runtime.dispose();
      } catch {
        // best effort
      }
    } else {
      await args.params.projectLaunchContext?.disposeNativeOperation?.().catch(() => {});
    }
    if (inputFinalizationFailed && args.params.runClass === 'bounded') return startResult;
    throw e;
  }
}
