import type { WorkflowTriggerEventValueV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { resolveWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { ActionExecutorContext, ActionExecutorDeps, WorkflowAcceptedAuthorizationV1, WorkflowAcceptedOriginV1, WorkflowAcceptedSnapshotV1, WorkflowActionLeafV1, WorkflowProjectTargetV1 } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { projectTargetActionApprovalInput } from '@happier-dev/protocol/actions/targetActionApprovalInputProjection';
import type { AutomationRunCause } from '@happier-dev/protocol/automations/run-cause';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { readWorkflowRunStarterAccountIdV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { readWorkflowOriginRequester } from './workflowOriginRequester';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { resolveWorkflowRunAdmittedLeafV1, type WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { resolveWorkflowAcceptedStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { WorkflowInvocationLifecycleV1, WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import { readRetainedVerifiedExternalActionRequester } from '../agentIsolation/verifiedExternalActionRequester';
import type { createCredentialedWorkflowMaterializationHostV1 } from '@/session/actions/workflowMaterializationHost';
import {
  getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { isWorkflowStepOfOwner, omitPullRequestGithubStepOwnership, type createWorkflowActionAdmissionReader, type WorkflowActionAdmission } from './workflowActionAdmission';
import { readAutomaticDeploymentOwnersForWorkflowAction } from './workflowAutomaticDeploymentOwner';
import type { createWorkflowRunMachineTransport } from './workflowMachineTransport';
import { readWorkflowRunLaunchProfileV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readWorkflowRunRequesterStartV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { admitAcceptedWorkflowRunAuthorization, readAcceptedWorkflowRunId } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { readWorkflowStartReviewedProfiles, type WorkflowStartReviewedProfile } from '@happier-dev/protocol/actions/executor/workflowRunApproval';
import { workflowTriggerRequiresAsk } from './sessionStepAsk';

/** Says which of the starting Run's limits a step works under, so a missing tool is no riddle. */
export function describeWorkflowCallerLimits({ callerLimits }: Pick<WorkflowAcceptedAuthorizationV1, 'callerLimits'>): string | undefined {
  const { workspaceWrites, onlyTools } = callerLimits ?? {};
  const writes = workspaceWrites === 'deny' ? 'may not change files'
    : workspaceWrites === 'ask' ? 'must ask before changing files' : undefined;
  const limits = [...(writes ? [writes] : []),
    ...(onlyTools ? [onlyTools.length ? `may use only these tools: ${onlyTools.join(', ')}` : 'may not use tools'] : [])];
  return limits.length ? `The Run that started this Workflow ${limits.join(' and ')}. This step has the same limits.` : undefined;
}

/** The Session a finished step worked in. */
export function readStepWorkSessionId(step: Pick<WorkflowProgressEnvelopeV1, 'execution'> & Readonly<{ lifecycle: WorkflowInvocationLifecycleV1 }>): string | undefined {
  const { lifecycle, execution } = step;
  return lifecycle === 'completed' && (execution?.kind === 'session' || execution?.kind === 'session_ready') ? execution.sessionId : undefined;
}

/** A Run's finished steps as it stored them, never what an input, a result or an Agent says about them. */
type ReadWorkflowRunFinishedSteps = () => Promise<readonly (Parameters<typeof readStepWorkSessionId>[0] & Readonly<{ runId: string }>)[]>;

/** The Sessions this Run works in: a step of it finished there. A row taken over from an earlier Run keeps that Run's id. */
async function readRunWorkSessionIds(runId: string, readFinishedSteps: ReadWorkflowRunFinishedSteps): Promise<readonly string[]> {
  return [...new Set((await readFinishedSteps()).flatMap(step => step.runId === runId ? readStepWorkSessionId(step) ?? [] : []))];
}

export function readWorkflowActionApprovalProfileId(execution: Readonly<{
  approvalProfileId?: string | null;
  origin?: WorkflowAcceptedOriginV1;
}>): string | null | undefined {
  return execution.approvalProfileId !== undefined
    ? execution.approvalProfileId : execution.origin?.actionPolicy?.approvalProfileId;
}

/** Host-private context from an accepted Workflow execution, never Action input. */
export function buildWorkflowActionContext(execution: Readonly<{
  runId: string;
  source?: WorkflowAcceptedSnapshotV1['source'];
  /** Where the step stands: `$root`, or the Workflow inside this one that holds it. */
  sourceKey?: string;
  frozenChildrenSavedBy?: WorkflowAcceptedSnapshotV1['frozenChildrenSavedBy'];
  triggerEventValues?: readonly WorkflowTriggerEventValueV1[];
  invocationRecordId?: string;
  workDepth?: number;
  authorization: WorkflowAcceptedAuthorizationV1;
  origin?: WorkflowAcceptedOriginV1;
  agentEdited?: boolean;
  visibleTeamId?: string | null;
  automationId?: string;
  automationCause?: AutomationRunCause;
  sessionStartup?: true;
  approvalProfileId?: string | null;
  workflowApprovalProfileSource?: ActionExecutorContext['workflowApprovalProfileSource'];
  startReviewedProfile?: WorkflowStartReviewedProfile;
  workspace?: Readonly<{ machineId: string; workspaceRefId?: string }>;
  sessionAttentionProjectId?: string | null;
  signal?: AbortSignal;
}>, requesterWorkAttributionV1?: RequesterWorkAttributionV1): ActionExecutorContext {
  const original = readWorkflowRunRequesterStartV1(execution.authorization) ? undefined
    : admitAcceptedWorkflowRunAuthorization(execution.authorization.externalActionExecutionAuthorization, execution.runId);
  const binding = original?.binding;
  if (execution.authorization.principal.kind === 'api' && (!original || !binding || 'authentication' in binding)) {
    throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
  }
  const starter = execution.origin?.authenticatedStarterV1;
  const starterSurface = execution.origin?.actionPolicy?.surface;
  const automationId = execution.automationId ?? (execution.source?.kind === 'automation' ? execution.source.automationId : undefined);
  const approvalProfileId = readWorkflowActionApprovalProfileId(execution);
  const approvalProfileSource = execution.workflowApprovalProfileSource
    ?? (execution.approvalProfileId === undefined ? execution.origin?.actionPolicy?.approvalProfileSource : undefined);
  const approvalProfileTeamOrGroupDerived = execution.approvalProfileId === undefined
    && execution.origin?.actionPolicy?.approvalProfileTeamOrGroupDerived === true;
  // Automated starts retain the Account's attribution. Only Run Now carries the person's direction.
  const unattendedSessionStartup = execution.sessionStartup === true
    && execution.automationCause !== undefined && execution.automationCause.kind !== 'manual';
  const personStarted = starter !== undefined && !unattendedSessionStartup;
  const startApprovedBy = starter === undefined ? execution.origin?.startApprovedBy?.accountId : undefined;
  const ownerAccountId = starter?.requester.accountId ?? startApprovedBy;
  const { source, frozenChildrenSavedBy, origin, triggerEventValues } = execution;
  const savedByOwner = (by?: 'person') => !execution.agentEdited && ownerAccountId !== undefined && source !== undefined
    && (source.kind !== 'repo' || source.versionApproval?.kind !== 'pullRequest' || 'triggerEventValues' in execution)
    && isWorkflowStepOfOwner({ source, frozenChildrenSavedBy, origin, triggerEventValues }, execution.sourceKey, ownerAccountId, by);
  const stepSavedByOwner = savedByOwner();
  // The owner chose the profile when they saved it in the step or its Workflow. One their Agent saved is still a change.
  const accountProfile = origin?.actionPolicy?.approvalProfileId ?? null;
  const teamOrGroupProfile = origin?.actionPolicy?.approvalProfileTeamOrGroupDerived === true;
  const selectedProfile = execution.approvalProfileId;
  const requester = origin?.actionRequestAttributionV1;
  const starterIsRequester = starter && requester?.origin === null && requester.requestRef === starter.requestRef
    && requester.requester?.accountId === starter.requester.accountId && requester.requester.serverId === starter.requester.serverId;
  // A start without a known person keeps the question.
  const requesterAccountId = requester ? requester.requester?.accountId : ownerAccountId;
  const restrictedAccountChoice = accountProfile === null && !teamOrGroupProfile
    && (selectedProfile === READ_ONLY_APPROVAL_PROFILE_ID || selectedProfile === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)
    && requesterAccountId !== undefined && source !== undefined
    && (source.kind !== 'repo' || source.versionApproval?.kind !== 'pullRequest' || 'triggerEventValues' in execution)
    && isWorkflowStepOfOwner({ source, frozenChildrenSavedBy, origin, triggerEventValues }, execution.sourceKey, requesterAccountId);
  const review = execution.sourceKey === '$root' ? execution.startReviewedProfile : undefined;
  const shownAtStart = !execution.agentEdited && review !== undefined && startApprovedBy !== undefined
    && review.profileId === selectedProfile && review.from === approvalProfileSource;
  const approvalProfileChange = !personStarted && execution.approvalProfileId !== undefined
    && !((approvalProfileSource === 'step' || approvalProfileSource === 'workflow') && savedByOwner('person'))
    && !restrictedAccountChoice && !shownAtStart && (selectedProfile !== accountProfile || teamOrGroupProfile);
  const attribution = readWorkflowOriginRequester(execution.origin);
  const causeSourceProjectId = execution.automationCause?.kind === 'trigger'
    && execution.automationCause.triggerKind === 'sessionLifecycle'
    && execution.automationCause.evidence.event === 'userActionRequired'
    && typeof execution.automationCause.evidence.sourceProjectId === 'string'
    && execution.automationCause.evidence.sourceProjectId.trim().length > 0
    ? execution.automationCause.evidence.sourceProjectId.trim()
    : undefined;
  const sessionAttentionProjectId = execution.sessionAttentionProjectId !== undefined
    ? execution.sessionAttentionProjectId
    : causeSourceProjectId;
  return {
    surface: 'agent' as const,
    authority: 'account_automation' as const,
    ...(original && binding ? {
      externalActionExecutionAuthorization: original,
      ...(!('authentication' in binding) ? { externalActionCredential: { accountId: binding.accountId, principalId: binding.principalId,
        credentialId: binding.credentialId, ...(binding.parentTokenId === undefined ? {} : { parentTokenId: binding.parentTokenId }), grant: binding.grant } } : {}),
      externalActionTarget: binding.target,
      runtimeAccountId: binding.accountId,
    } : {}),
    ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
    ...(approvalProfileSource ? { workflowApprovalProfileSource: approvalProfileSource } : {}),
    ...(workflowTriggerRequiresAsk(origin, execution.automationCause)
      ? { workflowTriggerAsk: true as const } : {}),
    ...(approvalProfileId === undefined ? {} : { approvalProfileTeamOrGroupDerived }),
    ...(approvalProfileChange ? { approvalProfileChange: true } : {}),
    ...(shownAtStart ? { workflowStartReviewedApprovalProfile: true as const } : {}),
    actionCaller: {
      kind: 'workflowRun' as const,
      runId: execution.runId,
      ...(execution.visibleTeamId !== undefined ? { visibleTeamId: execution.visibleTeamId } : {}),
      ...(automationId !== undefined && execution.automationCause ? {
        automation: { automationId, cause: execution.automationCause },
      } : {}),
      ...(execution.source && 'definitionId' in execution.source && execution.source.definitionId
        ? { workflowId: execution.source.definitionId } : {}),
      authorization: execution.authorization,
      ...(execution.sourceKey === '$root' && origin?.reviewImproveSource ? { reviewImproveSource: origin.reviewImproveSource } : {}),
      ...(stepSavedByOwner ? { stepSavedByOwner: true as const } : {}),
      // A person's press or command can start the Run through a plugin's Action; only then does a plugin's start name a starter.
      ...(startApprovedBy || personStarted && starterSurface === 'plugin' ? { startApprovedByOwner: true as const } : {}),
      ...(execution.origin?.invokedByOwner ? { invokedByOwner: true as const } : {}),
      ...(starter && (!requester || starterIsRequester) ? {
        authenticatedStarterV1: starter,
        ...(personStarted && (starterSurface === 'cli' || starterSurface === 'ui')
          ? { authenticatedStarterPolicySurface: starterSurface } : {}),
      } : {}),
    },
    executionRunWorkflowRunId: execution.runId,
    ...(execution.automationCause ? { workflowAutomationCause: execution.automationCause } : {}),
    ...(sessionAttentionProjectId !== undefined ? { sessionAttentionProjectId } : {}),
    ...(execution.invocationRecordId ? { workflowSessionInput: {
      purpose: 'invocation' as const, runId: execution.runId, invocationRecordId: execution.invocationRecordId,
      ...(execution.workDepth === undefined ? {} : { workDepth: execution.workDepth }),
    } } : {}),
    ...(attribution ? {
      actionRequestAttributionV1: attribution,
    } : {}),
    ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}),
    ...(execution.workspace ? { executionRunTargetMachineId: execution.workspace.machineId } : {}),
    callerPermissionMode: execution.authorization.admittedPermissionCeiling,
    ...(execution.authorization.machineDriveReach ? { machineDriveReach: execution.authorization.machineDriveReach } : {}),
    ...(execution.authorization.machineDriveReachCallerMachineId ? { machineDriveReachCallerMachineId: execution.authorization.machineDriveReachCallerMachineId } : {}),
    ...(execution.signal ? { signal: execution.signal } : {}),
  };
}

/** A trigger's inherited profile stays a Session limit even when the person presses Run now. */
export function projectWorkflowSessionStartApprovalDefaults(input: Readonly<{
  context?: ActionExecutorContext;
  approvalProfileId?: string | null;
  automationCause?: AutomationRunCause;
  startedBy?: WorkflowAcceptedSnapshotV1['startedBy'];
}>): Pick<ActionExecutorContext, 'approvalProfileTeamOrGroupDerived' | 'workflowSessionUsesManagedApprovalDefaults'> {
  if (input.approvalProfileId !== undefined) return {};
  if (input.automationCause !== undefined && input.context?.workflowApprovalProfileSource === undefined
    && typeof input.context?.approvalProfileId === 'string') return { approvalProfileTeamOrGroupDerived: true };
  return input.startedBy === 'agent' ? {} : { workflowSessionUsesManagedApprovalDefaults: true };
}

export function projectWorkflowPlanSave(input: Readonly<{
  actionId: string;
  runId: string;
  invocationRecordId: string;
  project: WorkflowAcceptedSnapshotV1['workspaceTarget']['project'];
  requesterAccountId: string;
}>): ActionExecutorContext['workflowPlanSave'] {
  if (input.actionId !== INTERNAL_TASK_CREATE_ACTION_ID_V1) return undefined;
  const { workspaceRefId } = input.project;
  return { origin: { runId: input.runId, invocationRecordId: input.invocationRecordId,
    ...(workspaceRefId === undefined ? {} : { workspaceRefId }) },
    requesterAccountId: input.requesterAccountId };
}

export type WorkflowActionPolicyContextFields = Pick<
  ActionExecutorContext,
  'actionCaller' | 'actionRequestAttributionV1' | 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived'
  | 'workflowApprovalProfileSource' | 'workflowTriggerAsk'
  | 'approvalProfileChange' | 'callerPermissionMode' | 'workflowSessionInput' | 'workflowAutomationCause' | 'automaticDeploymentOwner' | 'automaticDeploymentSourceOwner'
  | 'sessionAttentionProjectId' | 'workflowPlanSave' | 'agentStartContext' | 'reviewVerification' | 'machineDriveReach' | 'machineDriveReachCallerMachineId'
>;

export type WorkflowActionPolicyAdmissionContext = Readonly<{
  policy: WorkflowActionPolicyContextFields;
  actionInvocation: WorkflowInvocationBindingRowV1;
  structure: NonNullable<Awaited<ReturnType<typeof resolveWorkflowRunAdmittedLeafV1>>>;
  ancestorRowsById: ReadonlyMap<string, WorkflowInvocationBindingRowV1 | undefined>;
}>;

/** A verification step binds its scope and its own round to one result, already resolved in the recorded input. */
function readAcceptedReviewVerification(leaf: WorkflowActionLeafV1, input: unknown): ActionExecutorContext['reviewVerification'] {
  if (!leaf.reviewVerification) return undefined;
  const round = sameStrictJsonValue(leaf.reviewVerification, leaf.input?.reviewRound)
    && typeof input === 'object' && input !== null && 'reviewRound' in input
    ? ReviewRoundBindingV1Schema.safeParse(input.reviewRound) : undefined;
  // Without the scope the verifier would run as an ordinary Review.
  if (!round?.success) throw createActionExecuteFailureError({ ok: false,
    errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' });
  return { reviewId: round.data.reviewId, verify: true, roundOrdinal: round.data.roundOrdinal };
}

function matchesWorkflowDispatchInput(dispatch: Readonly<{
  admission: WorkflowActionAdmission;
  context: ActionExecutorContext;
  actionId: string;
  input: unknown;
}>, storedInput: unknown): boolean {
  const { actionId, input, context, admission } = dispatch;
  if (actionId !== DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1) return sameStrictJsonValue(storedInput, input);
  const binding = readRetainedVerifiedExternalActionRequester(context.externalActionExecutionAuthorization)?.authorization.binding;
  const nativeAdmission = binding?.deploymentNativeAdmission;
  if (!binding || binding.actionId !== actionId || binding.requestId !== context.actionRequestId
    || binding.workflowActionOrigin?.runId !== admission.run.id || binding.accountId !== admission.run.ownerAccountId
    || binding.custodianAccountId !== binding.accountId || !nativeAdmission
    || !('kind' in nativeAdmission) || nativeAdmission.kind !== 'restore') {
    return sameStrictJsonValue(storedInput, input);
  }

  // The signed restore binds the full input, including dataCheck. The Run only retains its redacted projection.
  try {
    if (!sameStrictJsonValue(nativeAdmission, projectDeploymentNativeAdmissionV1(actionId, input))) return false;
  } catch {
    return false;
  }
  if (sameStrictJsonValue(storedInput, input)) return true;
  const privatePaths = readActionSecretInputPaths(getActionSpec(actionId), input, { includeInactive: true });
  const projected = projectTargetActionApprovalInput(input, privatePaths);
  return projected !== null && sameStrictJsonValue(storedInput, projected.input);
}

/** Restore caller, selected policy, and resolved step ancestry from the accepted invocation the coordinator used. */
export async function readWorkflowActionPolicyAdmissionContext(input: Readonly<{
  admission: WorkflowActionAdmission;
  context: ActionExecutorContext;
}> & (Readonly<{ actionId: string; input: unknown; phase?: 'dispatch' }>
  | Readonly<{ phase: 'approval_replay'; resolveContext: ReturnType<typeof createWorkflowActionContextResolver> }>)
): Promise<WorkflowActionPolicyAdmissionContext | null> {
  const { admission, context } = input;
  const invocation = await admission.readActionInvocation(input.phase ?? 'dispatch');
  const execution = invocation?.progress.execution;
  if (!invocation || execution?.kind !== 'action' || execution.actionRequestId !== context.actionRequestId
    || (input.phase !== 'approval_replay' && (execution.actionId !== input.actionId
      || !matchesWorkflowDispatchInput(input, execution.input)))) return null;
  const accepted = admission.accepted;
  const ancestorPromises = new Map<string, Promise<WorkflowInvocationBindingRowV1 | undefined>>();
  const ancestorRowsById = new Map<string, WorkflowInvocationBindingRowV1 | undefined>();
  const readInvocation = (id: string): Promise<WorkflowInvocationBindingRowV1 | undefined> => {
    let pending = ancestorPromises.get(id);
    if (!pending) {
      pending = admission.readInvocation(id).then(row => {
        ancestorRowsById.set(id, row);
        return row;
      });
      ancestorPromises.set(id, pending);
    }
    return pending;
  };
  const structure = await resolveWorkflowRunAdmittedLeafV1({ ...accepted, invocation, revisions: admission.revisions,
    readInvocation, keyOfInvocation: row => row.index.id });
  const frozen = structure?.materializedLeaf;
  if (structure?.leaf.kind !== 'action' || structure.leaf.actionId !== execution.actionId
    || frozen?.kind !== 'action' || frozen.actionId !== execution.actionId) return null;
  const blockId = structure.leaf.id;
  const selected = resolveWorkflowAcceptedStepSelectionV1(frozen, structure.frame.item?.value, structure.inputs);
  const automaticDeploymentOwners = readAutomaticDeploymentOwnersForWorkflowAction(frozen, execution.actionId, execution.input);
  const executionContext = { runId: admission.run.id, source: structure.inserted ? undefined : accepted.source,
    sourceKey: structure.sourceKey, agentEdited: structure.agentEdited,
    frozenChildrenSavedBy: accepted.frozenChildrenSavedBy, triggerEventValues: accepted.triggerEventValues, invocationRecordId: invocation.index.id,
    workDepth: accepted.workDepth, authorization: accepted.authorization,
    workspace: accepted.workspaceTarget.project,
    visibleTeamId: admission.visibleTeamId,
    ...(admission.run.origin.kind === 'automation' && admission.run.origin.cause
      ? { automationId: admission.run.origin.automationId, automationCause: admission.run.origin.cause } : {}),
    ...(accepted.origin?.originSessionId ? { originSessionId: accepted.origin.originSessionId } : {}),
    ...(selected.role ? { role: selected.role } : {}),
    ...(selected.inputRoles ? { inputRoles: selected.inputRoles } : {}),
    ...(context.signal ? { signal: context.signal } : {}),
    ...(accepted.origin ? { origin: accepted.origin } : {}),
    startReviewedProfile: readWorkflowStartReviewedProfiles(accepted)?.get(blockId),
    ...(frozen.approvalProfileSource ? { workflowApprovalProfileSource: frozen.approvalProfileSource } : {}),
    ...(selected.selection.approvalProfileId === undefined ? {} : { approvalProfileId: selected.selection.approvalProfileId }) };
  const builtPolicy = input.phase === 'approval_replay'
    ? await input.resolveContext({ ...executionContext, readFinishedSteps: admission.readFinishedSteps }) : buildWorkflowActionContext(executionContext);
  const policy = omitPullRequestGithubStepOwnership(builtPolicy, accepted.source, execution.actionId, execution.input);
  const reviewVerification = input.phase === 'approval_replay'
    ? readAcceptedReviewVerification(structure.leaf, execution.input) : undefined;
  const workflowPlanSave = projectWorkflowPlanSave({
    actionId: execution.actionId, runId: admission.run.id, invocationRecordId: invocation.progress.logicalInvocationRecordId,
    project: accepted.workspaceTarget.project,
    requesterAccountId: readWorkflowRunStarterAccountIdV1(accepted.origin, admission.run.ownerAccountId),
  });
  return {
    policy: {
      ...(workflowPlanSave ? { workflowPlanSave } : {}),
      actionCaller: policy.actionCaller,
      ...(reviewVerification ? { reviewVerification } : {}),
      ...automaticDeploymentOwners,
      actionRequestAttributionV1: policy.actionRequestAttributionV1,
      approvalProfileId: policy.approvalProfileId,
      workflowApprovalProfileSource: policy.workflowApprovalProfileSource,
      workflowTriggerAsk: policy.workflowTriggerAsk,
      approvalProfileTeamOrGroupDerived: policy.approvalProfileTeamOrGroupDerived,
      approvalProfileChange: policy.approvalProfileChange,
      callerPermissionMode: policy.callerPermissionMode,
      workflowSessionInput: policy.workflowSessionInput,
      ...(policy.workflowAutomationCause ? { workflowAutomationCause: policy.workflowAutomationCause } : {}),
      ...(policy.sessionAttentionProjectId !== undefined ? { sessionAttentionProjectId: policy.sessionAttentionProjectId } : {}),
      ...(policy.agentStartContext ? { agentStartContext: policy.agentStartContext } : {}),
      ...(policy.machineDriveReach ? { machineDriveReach: policy.machineDriveReach } : {}),
      ...(policy.machineDriveReachCallerMachineId ? { machineDriveReachCallerMachineId: policy.machineDriveReachCallerMachineId } : {}),
    },
    actionInvocation: invocation,
    structure,
    ancestorRowsById,
  };
}

/** Restore caller and selected policy from the accepted invocation the coordinator used. */
export async function readWorkflowActionPolicyContext(input: Readonly<{
  admission: WorkflowActionAdmission;
  context: ActionExecutorContext;
}> & (Readonly<{ actionId: string; input: unknown; phase?: 'dispatch' }>
  | Readonly<{ phase: 'approval_replay'; resolveContext: ReturnType<typeof createWorkflowActionContextResolver> }>)
): Promise<WorkflowActionPolicyContextFields | null> {
  return (await readWorkflowActionPolicyAdmissionContext(input))?.policy ?? null;
}

/** Fresh host policy and accepted Run facts for new Workflow work, never Action operands. */
export function createWorkflowActionContextResolver(
  resolveMaterializer: ReturnType<typeof createCredentialedWorkflowMaterializationHostV1>,
  requesterWorkAttributionV1?: RequesterWorkAttributionV1,
  resolveRequesterContext?: ReturnType<typeof createWorkflowRunMachineTransport>['resolveActionRequesterContext'],
  requesterHttpHost?: Pick<Parameters<typeof projectExternalActionRequesterHttpAuthorization>[0],
    'serverId' | 'serverIdentityId' | 'serverHttpBaseUrl' | 'installationId' | 'privateKey'>,
  runStartMaterial?: Readonly<{ runId: string; birth: NonNullable<Parameters<typeof readWorkflowRunLaunchProfileV1>[0]> }>,
): (execution: Readonly<{
  runId: string;
  source?: WorkflowAcceptedSnapshotV1['source'];
  /** Where the step stands: `$root`, or the Workflow inside this one that holds it. */
  sourceKey?: string;
  frozenChildrenSavedBy?: WorkflowAcceptedSnapshotV1['frozenChildrenSavedBy'];
  triggerEventValues?: readonly WorkflowTriggerEventValueV1[];
  invocationRecordId?: string;
  authorization: WorkflowAcceptedAuthorizationV1;
  workspace: WorkflowProjectTargetV1;
  workDepth: number;
  originSessionId?: string;
  visibleTeamId?: string | null;
  origin?: WorkflowAcceptedOriginV1;
  automationId?: string;
  automationCause?: AutomationRunCause;
  sessionStartup?: true;
  approvalProfileId?: string | null;
  workflowApprovalProfileSource?: ActionExecutorContext['workflowApprovalProfileSource'];
  role?: import('@happier-dev/protocol').WorkflowMaterializedLeafV1['role'];
  inputRoles?: import('@happier-dev/protocol').WorkflowMaterializedLeafV1['inputRoles'];
  minSettingsVersion?: number | null;
  readFinishedSteps?: ReadWorkflowRunFinishedSteps;
  signal?: AbortSignal;
}>) => Promise<ActionExecutorContext> {
  const materializerBySignal = new WeakMap<
    AbortSignal,
    Map<string, ReturnType<typeof resolveMaterializer>>
  >();
  return async execution => {
    const signal = execution.signal;
    const minSettingsVersion = execution.minSettingsVersion ?? undefined;
    const materializerKey = (token: number, settingsVersion: number | undefined) =>
      `${execution.runId}\0${execution.workspace.machineId}\0${execution.workspace.directory}\0${token}\0${settingsVersion ?? ''}\0${minSettingsVersion ?? ''}`;
    let materializationPromise: ReturnType<typeof resolveMaterializer>;
    if (signal && !signal.aborted) {
      let byKey = materializerBySignal.get(signal);
      if (!byKey) {
        byKey = new Map();
        materializerBySignal.set(signal, byKey);
        signal.addEventListener('abort', () => {
          materializerBySignal.delete(signal);
        }, { once: true });
      }
      const key = materializerKey(
        getActiveAccountSettingsSnapshotLifetimeToken(),
        getActiveAccountSettingsSnapshot()?.settingsVersion,
      );
      const existing = byKey.get(key);
      if (existing) {
        materializationPromise = existing;
      } else {
        const currentByKey = byKey;
        const created = resolveMaterializer({
          machineId: execution.workspace.machineId,
          directory: execution.workspace.directory,
          signal,
          ...(minSettingsVersion === undefined ? {} : { minSettingsVersion }),
        }).then(resolved => {
          const settledKey = materializerKey(
            getActiveAccountSettingsSnapshotLifetimeToken(),
            getActiveAccountSettingsSnapshot()?.settingsVersion,
          );
          if (settledKey !== key && currentByKey.get(key) === created && !signal.aborted) {
            currentByKey.set(settledKey, created);
          }
          return resolved;
        });
        currentByKey.set(key, created);
        created.catch(() => {
          if (currentByKey.get(key) === created) currentByKey.delete(key);
        });
        materializationPromise = created;
      }
    } else {
      if (signal) materializerBySignal.delete(signal);
      materializationPromise = resolveMaterializer({
        machineId: execution.workspace.machineId,
        directory: execution.workspace.directory,
        ...(minSettingsVersion === undefined ? {} : { minSettingsVersion }),
        ...(signal ? { signal } : {}),
      });
    }
    const requesterPromise = resolveRequesterContext?.();
    const [materialization, requester] = await Promise.all([
      materializationPromise,
      requesterPromise,
    ]);
    const current = materialization.agentStartPolicySnapshot;
    const context = buildWorkflowActionContext(execution, requesterWorkAttributionV1);
    const root = context.externalActionExecutionAuthorization;
    const requesterHttpAuthorization = root && requesterHttpHost && execution.authorization.principal.kind === 'api' && readAcceptedWorkflowRunId(root)
      ? await projectExternalActionRequesterHttpAuthorization({
        ...requesterHttpHost, authorization: root, target: root.binding.target, rootAdmitted: true, signal,
      }) : null;
    const { callerLimits } = execution.authorization;
    const { runId, readFinishedSteps } = execution;
    const heldRun = runStartMaterial ?? requester?.requesterSessionBootstrap?.credentials.heldWorkflowRun;
    return { ...context, ...requester,
      ...(heldRun?.runId === runId ? {
        readHeldWorkflowRunStartPreset: (id: string) => readWorkflowRunLaunchProfileV1(heldRun.birth, id),
      } : {}),
      ...(requesterHttpAuthorization ? { externalActionExecutionAuthorization: requesterHttpAuthorization } : {}),
      ...(requester?.machineAdmission && !context.runtimeAccountId
        ? { runtimeAccountId: requester.machineAdmission.actorAccountId } : {}),
      ...(requester?.machineAdmission && execution.authorization.principal.kind === 'host'
        ? { admittedHostWorkflowRequester: requester.machineAdmission } : {}),
      defaultSessionId: execution.originSessionId ?? null,
      workspaceWrites: resolveWorkspaceWritesV1(callerLimits?.workspaceWrites, execution.role?.workspaceWrites),
      externalActionTarget: context.externalActionTarget ?? { kind: 'machine' as const, machineId: execution.workspace.machineId,
        project: { machineId: execution.workspace.machineId, directory: execution.workspace.directory,
          ...(execution.workspace.workspaceRefId ? { workspaceRefId: execution.workspace.workspaceRefId } : {}) } },
      sessionAgentSpawnPolicyV1: current.policy,
      agentStartContext: { caller: { kind: 'originless' as const, runId: execution.runId, runDepth: execution.workDepth,
          ...(execution.originSessionId ? { runOriginSessionId: execution.originSessionId } : {}) },
        ...(callerLimits ? { callerLimits } : {}),
        baseline: { machineId: execution.workspace.machineId, directory: execution.workspace.directory },
        ...(execution.authorization.machineDriveReach ? { machineDriveReach: execution.authorization.machineDriveReach } : {}),
        ...(execution.authorization.machineDriveReachCallerMachineId ? { machineDriveReachCallerMachineId: execution.authorization.machineDriveReachCallerMachineId } : {}),
        ledSubtreeSessionIds: [], ...(readFinishedSteps ? { readRunWorkSessionIds: () => readRunWorkSessionIds(runId, readFinishedSteps) } : {}),
        roles: { ...execution.inputRoles,
          ...(execution.role ? { [execution.role.roleId]: execution.role } : {}) },
        callerPermissionCeiling: execution.authorization.admittedPermissionCeiling,
        workDepthLimit: current.workDepthLimit, allowLists: current.allowLists } };
  };
}

/** Read the original step's Run-start context for a durable approval replay. */
export function createWorkflowActionReplayPolicyReader(
  readAdmission: ReturnType<typeof createWorkflowActionAdmissionReader> | null,
  resolveContext: ReturnType<typeof createWorkflowActionContextResolver> | null,
): ((context: ActionExecutorContext) => Promise<WorkflowActionPolicyContextFields | null>) {
  return async context => {
    if (!context.approvedActionReplay || context.actionCaller?.kind !== 'workflowRun'
      || !readAdmission || !resolveContext) return null;
    const admission = await readAdmission({ runId: context.actionCaller.runId, context, phase: 'approval_replay' });
    if (!admission) return null;
    return readWorkflowActionPolicyContext({ admission, context, phase: 'approval_replay', resolveContext });
  };
}

export function createWorkflowActionReplayStartContextReader(
  readAdmission: Parameters<typeof createWorkflowActionReplayPolicyReader>[0],
  resolveContext: Parameters<typeof createWorkflowActionReplayPolicyReader>[1],
): NonNullable<ActionExecutorDeps['resolveAgentStartContext']> {
  const readPolicy = createWorkflowActionReplayPolicyReader(readAdmission, resolveContext);
  return async context => {
    const policy = await readPolicy(context);
    return policy?.agentStartContext ? { ...policy.agentStartContext, acceptedStep: {
      workflowTriggerAsk: policy.workflowTriggerAsk,
      ...(policy.actionCaller ? { actionCaller: policy.actionCaller } : {}),
      ...(policy.approvalProfileTeamOrGroupDerived ? { approvalProfileTeamOrGroupDerived: true } : {}),
      ...(policy.reviewVerification ? { reviewVerification: policy.reviewVerification } : {}),
    } } : null;
  };
}
