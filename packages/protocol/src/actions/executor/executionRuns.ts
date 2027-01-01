import { resolveWorkspaceWritesV1 } from '../../prompts/roles/roleWorkspaceWritesV1.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';
import { readHostAdmittedReviewedChildV1 } from './deploymentRoleChild.js';
import { ExecutionRunHostLaunchOriginSchema, type ExecutionRunHostLaunchOrigin } from '../../execution/runs/startRequest.js';
import type { ExecutionRunIntent } from '../../execution/runs/runPrimitives.js';
import { DiscussionSelectionSourceV1Schema } from '../../discussions/content.js';
import { SessionInputSourceSessionV1Schema } from '../../sessions/messages/sessionInputAdmission.js';
import { normalizeId } from './inputReading.js';
import { normalizeResolvedOptions, tryNormalizeExecutionBackendOptionValue } from '../../inputs/inputOptions.js';
import { BackendTargetKeyV2Schema, buildBackendTargetKeyV2, parseBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { BackendTargetKeyV2InputSchema } from '../../backends/targets/backendTargetRefV2.js';
import { TeamCredentialProviderModelSelectionV1Schema, type TeamCredentialProviderModelSelectionV1 } from '../../teams/credentials/resourceV1.js';
import { readRecord, isRecord, hasOwn } from '../../inputs/inputRecords.js';
import { resolveExecutionBackendTargetSelectionForValue } from '../resolveActionBackendTargetSelection.js';
import { buildBackendTargetKey } from '../../backends/targets/backendTargetRef.js';
import { readExecutionRunStartRunCreation, ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema, withExecutionRunStartFailureDetails, type ExecutionRunStartResponse } from '../../execution/runs/responseSchemas.js';
import { readActionFailureEnvelope, readFailureEnvelopeDetails } from './actionFailureEnvelope.js';
import { normalizeActionExecutorThrownError } from './resultProjection.js';
import type { ActionExecuteFailure } from './types.js';
import { createActionExecuteFailureError, projectActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1, type ActionFailureCauseV1 } from '../actionExecutionResult.js';
import { isReviewNewRoundRunActionV1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1, type ActionId } from '../actionIds.js';
import { type DelegateStartInputSchema, ExecutionRunActionInputSchema, ExecutionRunStartActionRequestSchema, ExecutionRunStartInputSchema } from '../specs/executionRuns.js';
import { resolveDetachedRunTargetMachineId, resolveExecutionRunScope, resolveSessionControlTarget } from './sessionScope.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import { SavedSecretReferenceV1Schema, SecretReferenceOverlayV1Schema, type AdmittedPresetSecretBindingsV1,
  type SavedSecretReferenceV1, type SecretReferenceOverlayV1 } from '../../profiles/secretReferenceOverlayV1.js';
import { readReviewEnginePresetIdV1, readReviewReviewerListsV1, ReviewReviewerSelectionV1Schema, type ReviewStartInput } from '../../reviews/reviewStart.js';
import { readSessionStartConnectedAccountLayersV1, type SessionStartConnectedAccountLayersV1 } from '../../sessions/creation/sessionStartConnectedServicesV1.js';
import { carryActionFailureDiagnostic } from './actionFailureDiagnostic.js';
import { isApiTokenGrantActionAllowedV1, isModelRefGrantedByConstraintsV1, isPermissionModeGrantedV1, type CallerInputConstraintsV1 } from '../../auth/apiTokenGrant.js';
import { readBackendTargetKeyV2, resolveBackendTargetKeyV2, type BackendTargetRefV2Input } from '../../backends/targets/backendTargetRefV2.js';
import type { ProviderBoundModelRef } from '../../providers/selection/v1.js';
import { PersonalSessionModelRefSchema, projectSessionModelRefToExecutionModelSelection } from '../../providers/selection/v2.js';
import type { SessionModelRefV2 } from '../../providers/selection/v2.js';
import { resolveInheritedApprovalProfileIdV1 } from '../approvalProfiles.js';
import { readInitiatingActionCallerV1 } from '../invocationAuthority.js';
import { actionStartTargetUnavailableV1, captureRowPresetSecretBindingsV1, limitAgentStartToCallerV1, openCrewRunStartV1, openPersonAgentStartV1, resolveWorkflowAgentDefaultV1, stampAgentStartSelectionV1 } from './agentStartAdmission.js';
import { refuseAgentStartWhenNotReadyV1 } from './agents/agentBackendReadiness.js';
import { readOpenedLaunchProfileRevisionV1 } from '../../profiles/launchProfileRevisionV1.js';
import { prepareSessionStartV1, projectSessionStartPresetV1 } from '../../sessions/creation/resolveSessionStartV1.js';
import { narrowInheritedExecutionRunPermissionMode } from '../../execution/runs/intentPolicyMatrix.js';
import { defaultExecutionRunPermissionMode, executionRunPermissionModeFromSessionModeV1, executionRunPermissionIntentV1 } from '../executionRunActionPermissionMode.js';
import { actionInputValidationFailure } from './actionInputValidation.js';
import { readAdmittedAgentStarterV1 } from './admittedAgentStarter.js';
import { readCrewRunRowSelectorV1 } from '../agentStartActions.js';
import { buildSessionConfigOptionOverridesFromServerStart } from '../../sessions/metadata/metadataOverridesV1.js';

type RunPresetAuthoredV1 = Pick<ReturnType<typeof ExecutionRunStartInputSchema.parse>, 'sessionId' | 'roleId' | 'secretReferenceOverlay' | 'backendTarget'
  | 'modelId' | 'modelSelection' | 'teamCredentialModel' | 'permissionMode' | 'capabilitySelection' | 'approvalProfileId'>
  & Readonly<{ connectedServices?: unknown; connectedServicesByBackendTargetKey?: unknown; connectedServicesDefaultServiceIds?: unknown; childSelection?: unknown;
    sessionConfigOptionOverrides?: unknown; configOptions?: unknown }>;

type OpenedRunPresetV1 = Extract<Awaited<ReturnType<typeof openPersonAgentStartV1>>, { ok: true }>;

function openRunPresetV1(presetId: string, authored: RunPresetAuthoredV1, context: ActionExecutorContext, deps: ActionExecutorDeps) {
  return openPersonAgentStartV1({ profileId: presetId, roleId: authored.roleId,
    secretReferenceOverlay: authored.secretReferenceOverlay }, deps, context, 'background_run');
}

/** The one start decision for a Run's Preset: what the caller names, then the Preset, then the Role. */
async function selectRunPresetV1(
  presetId: string,
  authored: RunPresetAuthoredV1,
  context: ActionExecutorContext,
  deps: ActionExecutorDeps,
  setup?: OpenedRunPresetV1,
) {
  const opened = setup ?? await openRunPresetV1(presetId, authored, context, deps);
  if (!opened.ok) return opened;
  const { preset, role } = opened.documents;
  const secrets = projectRunPresetSecretsV1(opened.context.admittedPresetSecretBindingsV1);
  const routingFor = (key: string) => {
    const canonical = BackendTargetKeyV2Schema.safeParse(key);
    if (!canonical.success) return undefined;
    if (deps.readSessionStartAgentRouting) return deps.readSessionStartAgentRouting(canonical.data);
    const target = parseBackendTargetKeyV2(canonical.data);
    // A Preset configures an Agent; another backend cannot take its fields.
    return target.kind === 'agent' ? { key: canonical.data, target } : undefined;
  };
  const target = authored.backendTarget && routingFor(buildBackendTargetKeyV2(authored.backendTarget));
  if (authored.backendTarget && !target) {
    return actionStartTargetUnavailableV1(context, 'agent_start_context', 'selection_unavailable');
  }
  const explicitModel = authored.modelId !== undefined || authored.modelSelection !== undefined
    || authored.teamCredentialModel !== undefined;
  const explicitRoute = authored.connectedServices !== undefined || authored.connectedServicesByBackendTargetKey !== undefined
    || authored.connectedServicesDefaultServiceIds !== undefined || authored.childSelection !== undefined;
  const startPreset = preset && projectSessionStartPresetV1(preset);
  const accounts = explicitRoute || startPreset?.connectedAccounts?.length === 0 ? undefined
    : readSessionStartConnectedAccountLayersV1(startPreset?.connectedAccounts, undefined);
  const prepared = prepareSessionStartV1({
    composer: { target, modelSelection: explicitModel ? null : undefined,
      permissionMode: authored.permissionMode && executionRunPermissionIntentV1(authored.permissionMode),
      capabilitySelection: authored.capabilitySelection, approvalProfileId: authored.approvalProfileId },
    preset: startPreset,
    role: role && { ok: true, selection: role },
    account: {}, managed: {}, routingFor, setupConnectedAccounts: accounts,
  });
  if (!prepared.ok) return { ok: false as const, errorCode: prepared.refusal.code, error: prepared.refusal.code, details: prepared.refusal };
  // Some attached Runs and task-owned runners can launch without a backend
  // choice. The Run schema owns that decision after any Preset fields settle.
  const facts = accounts !== undefined ? await readRunPresetAccountFactsV1(accounts, prepared.agentTarget, authored, context, deps) : undefined;
  if (facts && 'ok' in facts) return facts;
  const selected = prepared.agentTarget ? prepared.complete({ setupConnectedServiceFacts: facts }) : undefined;
  if (selected?.ok === false) return { ok: false as const, errorCode: selected.refusal.code, error: selected.refusal.code, details: selected.refusal };
  const fields = selected?.fields;
  const connectedServices = selected?.connected.bindings;
  // As on a Crew row, options the start names itself replace the Preset's.
  const sessionConfigOptionOverrides = fields?.configuration && authored.sessionConfigOptionOverrides === undefined && authored.configOptions === undefined
    ? buildSessionConfigOptionOverridesFromServerStart(fields.configuration) : null;
  return { ok: true as const, role, fields, connectedServices,
    launchProfileRevision: preset && readOpenedLaunchProfileRevisionV1(preset),
    secrets,
    options: {
      ...(sessionConfigOptionOverrides ? { sessionConfigOptionOverrides } : {}),
      ...(prepared.workspaceWrites ? { workspaceWrites: prepared.workspaceWrites } : {}),
    },
    // Like a Crew row, a choice without a model or account of its own runs that Agent's default.
    agentDefault: Boolean(fields) && !authored.backendTarget && !explicitModel && !explicitRoute
      && !fields?.modelSelection && connectedServices === undefined,
    permissionMode: authored.permissionMode
      ?? (fields?.permissionMode && executionRunPermissionModeFromSessionModeV1(fields.permissionMode)),
    model: fields?.modelSelection ? projectSessionModelRefToExecutionModelSelection(fields.modelSelection.ref) : undefined };
}

/** The accounts a Preset names, read under the requester for the Machine this Run starts on. */
async function readRunPresetAccountFactsV1(choices: SessionStartConnectedAccountLayersV1, agentTarget: AgentExecutionTargetV1 | undefined,
  authored: RunPresetAuthoredV1, context: ActionExecutorContext, deps: ActionExecutorDeps) {
  const unavailable = { ok: false as const, error: 'connected_services_default_unavailable',
    errorCode: 'connected_services_default_unavailable', effectAttempted: false };
  const sessionId = resolveExecutionRunScope(authored, context);
  const placement = sessionId ? await resolveSessionControlTarget(deps, context, sessionId) : undefined;
  if (placement && !placement.ok) return placement;
  const machineId = placement ? placement.machineId : resolveDetachedRunTargetMachineId(context);
  return deps.readCrewRunSetupConnectedServiceFacts && machineId && agentTarget
    ? await deps.readCrewRunSetupConnectedServiceFacts({ choices, agentTarget, machineId, context }) : unavailable;
}

/**
 * Like a Session start, a Run carries only the references its Preset names. The launch opens the current secrets as the
 * person who starts, so nobody's list is read here.
 */
function projectRunPresetSecretsV1(admitted: AdmittedPresetSecretBindingsV1 | undefined, override?: SecretReferenceOverlayV1) {
  const exact: Record<string, SavedSecretReferenceV1> = { ...override?.bindings };
  const presetSecretReferences: Record<string, string> = {};
  for (const [name, binding] of Object.entries(admitted?.bindings ?? {})) {
    if (Object.hasOwn(exact, name)) continue;
    const reference = SavedSecretReferenceV1Schema.safeParse(binding);
    if (reference.success) exact[name] = reference.data;
    else presetSecretReferences[name] = binding.ref;
  }
  // Only the launch knows the Machine's environment, so it settles what no Saved Secret supplies.
  const requiredMachineSecretNames = admitted?.requirements.flatMap(({ name, required }) =>
    required && !Object.hasOwn(admitted.bindings, name) && !Object.hasOwn(exact, name) ? [name] : []) ?? [];
  return {
    ...(requiredMachineSecretNames.length > 0 ? { requiredMachineSecretNames } : {}),
    ...(Object.keys(exact).length > 0 ? { secretReferenceOverlay: SecretReferenceOverlayV1Schema.parse({ v: 1, bindings: exact }) } : {}),
    ...(Object.keys(presetSecretReferences).length > 0 ? { presetSecretReferences } : {}),
  };
}

/** A Crew row's Preset gives its Run the same instructions, values and Saved Secrets as a Run started with that Preset, unless the start names its own. */
export async function prepareCrewRunStartV1(actionId: Parameters<typeof openCrewRunStartV1>[0], input: Parameters<typeof openCrewRunStartV1>[1],
  deps: ActionExecutorDeps, context: ActionExecutorContext, start: Parameters<typeof openCrewRunStartV1>[4]) {
  const opened = await openCrewRunStartV1(actionId, input, deps, context, start);
  const preset = opened?.ok ? opened.preset ?? opened.rowPreset : undefined;
  if (!opened?.ok || !preset) return opened;
  if (opened.retainedSessionOnly) return { ...opened, input: { ...opened.input, launchProfileId: preset.id } };
  const captured = captureRowPresetSecretBindingsV1(opened.preset, opened.rowPreset,
    SecretReferenceOverlayV1Schema.safeParse(input.secretReferenceOverlay).data, context);
  if (!captured.ok) return { ...captured, effectAttempted: false };
  const secrets = projectRunPresetSecretsV1(captured.context.admittedPresetSecretBindingsV1);
  const launchProfileRevision = readOpenedLaunchProfileRevisionV1(preset);
  return { ...opened, input: { ...opened.input, ...secrets, launchProfileId: preset.id,
    ...(launchProfileRevision ? { launchProfileRevision } : {}) } };
}

/** Resolve an authored Preset under the requester before authorization records the start's input. */
export async function prepareRunStartPresetV1(
  actionId: string,
  input: Readonly<Record<string, unknown>>,
  context: ActionExecutorContext,
  deps: ActionExecutorDeps,
  admittedDefaultSessionPresetId?: string,
) {
  let setup: OpenedRunPresetV1 | undefined;
  if (context.workflowAgentDefault?.actionId === actionId) {
    const presetId = actionId === 'execution.run.start' ? input.presetId : input.launchProfileId;
    if (typeof presetId === 'string' && presetId !== admittedDefaultSessionPresetId) {
      const opened = await openRunPresetV1(presetId, input as RunPresetAuthoredV1, context, deps);
      if (!opened.ok) return opened;
      setup = opened;
      input = resolveWorkflowAgentDefaultV1(input, context.workflowAgentDefault, opened.documents);
    }
  }
  if (actionId === REVIEW_START_ACTION_ID_V1) {
    return prepareReviewPresetsV1(input as ReviewStartInput, context, deps, setup, admittedDefaultSessionPresetId);
  }
  if (actionId === SUBAGENTS_DELEGATE_START_ACTION_ID_V1 && admittedDefaultSessionPresetId !== undefined
    && input.launchProfileId === admittedDefaultSessionPresetId && input.permissionMode !== undefined && input.roleId === undefined) {
    const secrets = projectRunPresetSecretsV1(context.admittedPresetSecretBindingsV1,
      SecretReferenceOverlayV1Schema.safeParse(input.secretReferenceOverlay).data);
    return { ok: true as const, input: { ...input, ...secrets } };
  }
  return actionId === 'execution.run.start'
    ? prepareExecutionRunPresetV1(input as ReturnType<typeof ExecutionRunStartInputSchema.parse>, context, deps, setup)
    : prepareIntentRunPresetV1(actionId === 'voice_agent.start' ? 'voice_agent' : 'delegate', input as IntentRunStartInputV1, context, deps, setup);
}

/**
 * Starts whose authored Preset still has to be resolved. Delegation and voice keep its id beside the permission it decided.
 * A start that names a Crew row takes its Preset where the row is opened.
 */
export function hasUnresolvedRunPresetV1(actionId: string, input: Readonly<Record<string, unknown>>, admitted: boolean): boolean {
  if (readCrewRunRowSelectorV1(actionId, input) !== undefined) return false;
  if (actionId === 'execution.run.start') return input.presetId !== undefined;
  // A bound round carries the reviewers its Review start already resolved.
  if (actionId === REVIEW_START_ACTION_ID_V1) return !admitted && input.reviewRound === undefined
    && readReviewReviewerListsV1(input as ReviewStartInput).flat().some(reviewer => reviewer.kind === 'engine' && readReviewEnginePresetIdV1(input as ReviewStartInput, reviewer));
  return (actionId === SUBAGENTS_DELEGATE_START_ACTION_ID_V1 || actionId === 'voice_agent.start')
    && typeof input.launchProfileId === 'string'
    && !(admitted && input.permissionMode !== undefined);
}

async function prepareExecutionRunPresetV1(
  input: ReturnType<typeof ExecutionRunStartInputSchema.parse>,
  context: ActionExecutorContext,
  deps: ActionExecutorDeps,
  setup?: OpenedRunPresetV1,
) {
  const { presetId, ...authored } = input;
  if (!presetId) return { ok: true as const, input: authored };
  const selected = await selectRunPresetV1(presetId, authored, context, deps, setup);
  if (!selected.ok) return selected;
  const { fields, role } = selected;
  const promptBehavior = authored.codingPromptBehaviorOverrides ?? fields?.codingPromptBehaviorOverrides;
  // An API-token caller signs this input as strict JSON, so a choice nobody made stays absent.
  const admitted = ExecutionRunStartActionRequestSchema.safeParse({
    ...authored,
    launchProfileId: presetId,
    ...(selected.launchProfileRevision ? { launchProfileRevision: selected.launchProfileRevision } : {}),
    permissionMode: authored.permissionMode ?? narrowInheritedExecutionRunPermissionMode(
      authored.intent, selected.permissionMode ?? defaultExecutionRunPermissionMode(authored.intent),
    ),
    ...(role ? { roleId: role.roleId } : {}),
    ...selected.secrets,
    ...selected.options,
    ...(fields ? {
      backendTarget: authored.backendTarget ?? fields.agentTarget,
      ...selected.model,
      ...(selected.agentDefault ? { childSelection: 'agentDefault' as const } : {}),
      ...(selected.connectedServices ? { connectedServices: selected.connectedServices } : {}),
      ...(fields.approvalProfileId === undefined ? {} : { approvalProfileId: fields.approvalProfileId }),
      ...(fields.capabilitySelection ? { capabilitySelection: fields.capabilitySelection } : {}),
      ...(promptBehavior ? { codingPromptBehaviorOverrides: promptBehavior } : {}),
    } : {}),
  });
  return admitted.success ? { ok: true as const, input: admitted.data } : actionInputValidationFailure(admitted.error);
}

/** Each reviewer runs on the model, accounts and secrets its own Preset names; the Review keeps its own permission. */
async function prepareReviewPresetsV1(input: ReviewStartInput, context: ActionExecutorContext, deps: ActionExecutorDeps,
  setup?: OpenedRunPresetV1, admittedDefaultSessionPresetId?: string) {
  const lists: ReviewStartInput['reviewers'][] = [];
  for (const list of readReviewReviewerListsV1(input)) {
    const reviewers: ReviewStartInput['reviewers'] = [];
    for (const reviewer of list) {
      const presetId = reviewer.kind === 'engine' ? readReviewEnginePresetIdV1(input, reviewer) : undefined;
      if (reviewer.kind !== 'engine' || !presetId) { reviewers.push(reviewer); continue; }
      // The inherited Session Role stays out of the Run. Its admitted secret references still reach the Run host.
      if (presetId === admittedDefaultSessionPresetId && reviewer.launchProfileId === undefined
        && reviewer.roleId === undefined && input.roleId === undefined) {
        const secrets = projectRunPresetSecretsV1(context.admittedPresetSecretBindingsV1,
          reviewer.secretReferenceOverlay ?? input.secretReferenceOverlay);
        reviewers.push(ReviewReviewerSelectionV1Schema.parse({ ...reviewer, ...secrets }));
        continue;
      }
      // The Agent that runs a review engine is the one its model and accounts belong to.
      const backendTarget = normalizeExecutionBackendTargetValue(reviewer.runnerAgentTarget
        ? resolveBackendTargetKeyV2(reviewer.runnerAgentTarget) : reviewer.engineId);
      // The Review's own Preset sets up its Agents; a review engine without one keeps its own setup.
      if (reviewer.launchProfileId === undefined && backendTarget.kind !== 'agent') { reviewers.push(reviewer); continue; }
      const { modelId = typeof input.modelId === 'string' ? input.modelId : undefined, modelSelection = input.modelSelection,
        teamCredentialModel = input.teamCredentialModel, approvalProfileId = input.approvalProfileId, childSelection = input.childSelection,
        connectedServices = input.connectedServices, secretReferenceOverlay = input.secretReferenceOverlay, roleId = input.roleId,
        sessionConfigOptionOverrides = input.sessionConfigOptionOverrides, capabilitySelection = input.capabilitySelection,
        codingPromptBehaviorOverrides = input.codingPromptBehaviorOverrides } = reviewer;
      const selected = await selectRunPresetV1(presetId, { sessionId: input.target ? null : input.sessionId, roleId,
        backendTarget, modelId, modelSelection, teamCredentialModel, approvalProfileId,
        childSelection, connectedServices, connectedServicesByBackendTargetKey: input.connectedServicesByBackendTargetKey, secretReferenceOverlay,
        sessionConfigOptionOverrides, configOptions: input.configOptions, capabilitySelection,
      }, context, deps, list === input.reviewers ? setup : undefined);
      if (!selected.ok) return selected;
      const tools = capabilitySelection ?? selected.fields?.capabilitySelection;
      const promptBehavior = codingPromptBehaviorOverrides ?? selected.fields?.codingPromptBehaviorOverrides;
      reviewers.push(ReviewReviewerSelectionV1Schema.parse({ ...reviewer, ...selected.model, ...selected.secrets, ...selected.options,
        ...(selected.role ? { roleId: selected.role.roleId } : {}),
        ...(tools === undefined ? {} : { capabilitySelection: tools }),
        ...(promptBehavior === undefined ? {} : { codingPromptBehaviorOverrides: promptBehavior }),
        ...(selected.connectedServices ? { connectedServices: selected.connectedServices } : {}),
        ...(selected.fields?.approvalProfileId !== undefined ? { approvalProfileId: selected.fields.approvalProfileId } : {}) }));
    }
    lists.push(reviewers);
  }
  const [reviewers, ...steps] = lists;
  return { ok: true as const, input: { ...input, reviewers: reviewers!,
    ...(input.steps ? { steps: input.steps.map((step, index) => ({ ...step, reviewers: steps[index]! })) } : {}) } };
}

type IntentRunStartInputV1 = ReturnType<typeof DelegateStartInputSchema.parse> & Pick<RunPresetAuthoredV1, 'capabilitySelection' | 'childSelection'>;

/** Delegation and voice name their Agent themselves; the Preset decides what the caller left out. */
async function prepareIntentRunPresetV1(intent: 'delegate' | 'voice_agent', input: IntentRunStartInputV1, context: ActionExecutorContext,
  deps: ActionExecutorDeps, setup?: OpenedRunPresetV1) {
  const keys = input.backendTargetKeys ?? [];
  // A Preset sets up one Agent.
  if (keys.length > 1) return { ok: false as const, errorCode: 'execution_run_profile_requires_single_engine',
    error: 'execution_run_profile_requires_single_engine' };
  const selected = await selectRunPresetV1(input.launchProfileId!, { ...input,
    backendTarget: keys[0] === undefined ? undefined : normalizeExecutionBackendTargetValue(keys[0]) }, context, deps, setup);
  if (!selected.ok) return selected;
  const { fields } = selected;
  return { ok: true as const, input: { ...input,
    ...(selected.launchProfileRevision ? { launchProfileRevision: selected.launchProfileRevision } : {}),
    ...(keys.length === 0 && fields ? { backendTargetKeys: [buildBackendTargetKeyV2(fields.agentTarget)] } : {}),
    ...(selected.role ? { roleId: selected.role.roleId } : {}),
    permissionMode: selected.permissionMode ?? defaultExecutionRunPermissionMode(intent),
    ...(selected.model && input.childSelection === undefined ? selected.model : {}),
    ...(selected.connectedServices ? { connectedServices: selected.connectedServices } : {}),
    ...selected.secrets,
    ...selected.options,
    ...(fields?.capabilitySelection ? { capabilitySelection: fields.capabilitySelection } : {}),
    ...(intent === 'delegate' && input.codingPromptBehaviorOverrides === undefined && fields?.codingPromptBehaviorOverrides
      ? { codingPromptBehaviorOverrides: fields.codingPromptBehaviorOverrides } : {}),
    ...(fields?.approvalProfileId !== undefined ? { approvalProfileId: fields.approvalProfileId } : {}),
  } };
}


/** Public Run aliases and original Machine delivery share the semantic Review root. */
export function projectReviewNewRoundRunInvocationV1(actionId: string, input: unknown, context: ActionExecutorContext):
  Readonly<{ actionId: typeof REVIEW_NEW_ROUND_ACTION_ID_V1; input: Record<string, unknown> }> | null {
  if (!isReviewNewRoundRunActionV1(actionId, readRecord(input).actionId)) return null;
  const native = ExecutionRunActionInputSchema.safeParse(input);
  if (!native.success) return null;
  const sessionId = resolveExecutionRunScope(native.data, context);
  return { actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
    input: { ...readRecord(native.data.input), runId: native.data.runId,
      ...(sessionId ? { sessionId } : { target: { kind: 'detached' } }) } };
}

/** Native Run dispatch consumes the same admitted selection for every start Action. */
export async function startExecutionRunWithSelectionV1(
  deps: ActionExecutorDeps,
  sessionId: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[0],
  input: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[1],
  opts: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2],
  context: ActionExecutorContext,
) {
  if (!deps.executionRunStart) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:execution.run.start' };
  const resolved = context.agentStartContext;
  const machineId = opts?.targetMachineId ?? context.executionRunTargetMachineId;
  const current = resolved && machineId && machineId !== resolved.baseline.machineId
    ? { ...resolved, baseline: { machineId: resolved.baseline.machineId, directory: resolved.baseline.directory } } : resolved;
  // An attached host can inherit the Session profile. A detached host can use
  // its default when neither the caller nor its admission chose a profile.
  const leaveProfileToHost = input.approvalProfileId === undefined && (sessionId === null
    ? !input.resumeHandle && context.approvalProfileId == null
    : context.approvalProfileId === undefined);
  const parentTarget = current?.baseline.configuration?.agentTarget;
  const usesRequesterDefault = parentTarget && current?.initiator !== 'user' && current?.caller.kind === 'session'
    && !current.attachedCallerRunId && current.caller.sessionId === sessionId
    && !context.runtimeRunId
    && !context.startedCrewRunRow && input.roleId === undefined && !input.resumeHandle
    && (input.intent === 'delegate' || input.intent === 'agent')
    && input.childSelection === undefined && input.modelId === undefined && input.modelSelection === undefined
    && input.teamCredentialModel === undefined && input.connectedServices === undefined
    && input.connectedServicesDefaultServiceIds === undefined;
  const caller = usesRequesterDefault ? readInitiatingActionCallerV1(context.actionCaller) : undefined;
  const targetKey = caller?.kind === 'session' && caller.sessionId === sessionId
    ? readBackendTargetKeyV2(input.runnerAgentTarget ?? input.backendTarget) : null;
  const { approvalProfileId, ...authored } = input;
  const startInput = parentTarget && targetKey && targetKey !== buildBackendTargetKeyV2(parentTarget)
    ? { ...authored, childSelection: 'agentDefault' as const } : authored;
  const request = leaveProfileToHost ? startInput : { ...startInput,
    approvalProfileId: resolveInheritedApprovalProfileIdV1(approvalProfileId, context.approvalProfileId) };
  const admitted = limitAgentStartToCallerV1(current && !context.startedCrewRunRow
    ? stampAgentStartSelectionV1(request, { workDepth: context.agentStartWorkDepth ?? 0 }, 'execution_run', current, sessionId) : request,
    'execution_run', current);
  // The refusal-only baseline cannot admit other selections that previously
  // needed a full snapshot. An explicit Account default is already independent.
  if (resolved?.baseline.directParentCustody
    && (!current?.baseline.directParentCustody || input.childSelection !== 'agentDefault' && !context.startedCrewRunRow)) {
    return classifyExecutionRunStartFailure(actionStartTargetUnavailableV1(context, 'agent_start_context', 'caller_agent_unavailable'), 'noRunCreated');
  }
  const notReady = await refuseAgentStartWhenNotReadyV1(deps, {
    machineId: machineId ?? opts?.exactMachineId ?? resolved?.baseline.machineId ?? normalizeId(context.defaultSessionMachineId),
    backendTarget: input.backendTarget,
  }, context).catch((error: unknown) => {
    // The caller left before the start was sent, so no Run began.
    throw context.signal?.aborted ? createActionExecuteFailureError(classifyExecutionRunStartFailure({ ok: false,
      ...normalizeActionExecutorThrownError(error, undefined, 'cancelled') }, 'noRunCreated', error)) : error;
  });
  if (notReady) return notReady;
  const notGranted = refuseExecutionRunStartOutsideCallerGrantV1(admitted, context);
  if (notGranted) return notGranted;
  const { request: startRequest, ...starter } = separateHostLaunchOrigin(admitted);
  const workspaceWrites = resolveWorkspaceWritesV1(admitted.workspaceWrites, opts?.workspaceWrites,
    context.agentStartWorkspaceWrites, context.workspaceWrites, current?.callerLimits?.workspaceWrites);
  return deps.executionRunStart(sessionId, startRequest, { ...opts, ...starter,
    ...(context.workflowTriggerAsk ? { workflowTriggerAsk: context.workflowTriggerAsk } : {}),
    ...(workspaceWrites === undefined ? {} : { workspaceWrites }),
    ...(context.reviewVerification ? { reviewVerification: context.reviewVerification } : {}),
    ...(current ? { agentStartContext: current } : {}),
    ...(context.admittedRestrictedSessionRunStart
      ? { admittedRestrictedSessionRunStart: context.admittedRestrictedSessionRunStart } : {}),
    ...(context.agentStartWorkCapacityShareV1 === undefined ? {} : { workCapacityShareV1: context.agentStartWorkCapacityShareV1 }),
    ...(context.startedCrewRunRow ? { startedCrewRow: context.startedCrewRunRow, startedCrewRole: context.startedCrewRunRole } : {}),
    ...(context.approvalProfileId === undefined ? {} : { approvalProfileId: context.approvalProfileId }),
    ...(input.approvalProfileId === undefined && !leaveProfileToHost ? { approvalProfileInherited: true as const } : {}),
    approvalProfileTeamOrGroupDerived:
    input.approvalProfileId === undefined && context.approvalProfileTeamOrGroupDerived === true });
}

/** The model a Start request names, in the vocabulary the caller-constraint owner reads. */
function readExecutionRunStartModelRefV1(request: Readonly<Record<string, unknown>>): ProviderBoundModelRef | SessionModelRefV2 | 'automatic' {
  if (request.teamCredentialModel !== undefined) {
    const team = TeamCredentialProviderModelSelectionV1Schema.safeParse(request.teamCredentialModel);
    if (!team.success) return 'automatic';
    const { kind: _kind, ...teamRef } = team.data;
    return { source: 'team_resource', ...teamRef };
  }
  if (request.modelSelection != null) {
    const selection = PersonalSessionModelRefSchema.safeParse(request.modelSelection);
    return selection.success ? selection.data : 'automatic';
  }
  const modelId = normalizeId(request.modelId);
  if (!modelId) return 'automatic';
  try {
    return { agentTargetKey: resolveBackendTargetKeyV2((request.runnerAgentTarget ?? request.backendTarget) as BackendTargetRefV2Input),
      providerConnectionId: null, modelId };
  } catch {
    return 'automatic';
  }
}

/** Every model a Start request uses. Voice also commits with a second model, which an omission leaves to the host. */
function readExecutionRunStartModelRefsV1(request: Readonly<Record<string, unknown>>) {
  if (request.intent !== 'voice_agent') return [readExecutionRunStartModelRefV1(request)];
  const voice = readRecord(request.intentInput);
  return [
    readExecutionRunStartModelRefV1({ ...request, modelId: request.modelId ?? request.chatModelId }),
    readExecutionRunStartModelRefV1({ backendTarget: request.backendTarget, runnerAgentTarget: request.runnerAgentTarget,
      modelId: request.commitModelId, modelSelection: voice.commitModelSelection, teamCredentialModel: voice.commitTeamCredentialModel }),
  ];
}

/**
 * The admitted caller's model and permission limits bind every Run its invocation starts,
 * including a nested Start whose model a host resolved from a saved setting. The mode is the
 * one the Run gets, after its Preset and default; a Run without tools needs no mode at all.
 * A Preset's Saved Secrets open at their current version, so a token hands one over only if it may list them.
 */
export function refuseExecutionRunStartOutsideCallerGrantV1(
  request: Readonly<Record<string, unknown>>,
  context: Pick<ActionExecutorContext, 'callerInputConstraints' | 'externalActionCredential'>,
): ActionExecuteFailure | null {
  const constraints = [context.callerInputConstraints, context.externalActionCredential?.grant]
    .filter((value): value is CallerInputConstraintsV1 => value !== undefined);
  const refuse = (errorCode: 'model_not_granted' | 'permission_mode_not_granted'): ActionExecuteFailure => ({
    ok: false, errorCode, error: errorCode, details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') });
  const grant = context.externalActionCredential?.grant;
  if (grant && request.presetSecretReferences != null && !isApiTokenGrantActionAllowedV1(grant, 'secrets.list')) {
    return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied',
      details: withExecutionRunStartFailureDetails({ reason: 'action_not_granted', actionId: 'secrets.list' }, 'noRunCreated') };
  }
  if (constraints.some(value => value.models !== null)
    && !readExecutionRunStartModelRefsV1(request).every(ref => isModelRefGrantedByConstraintsV1(constraints, ref))) return refuse('model_not_granted');
  const mode = normalizeId(request.permissionMode) || defaultExecutionRunPermissionMode(request.intent as ExecutionRunIntent);
  if (mode !== 'no_tools' && !constraints.every(value => isPermissionModeGrantedV1(value, executionRunPermissionIntentV1(mode)))) {
    return refuse('permission_mode_not_granted');
  }
  return null;
}

export function resolveExecutionRunLaunchOrigin(ctx: ActionExecutorContext): ExecutionRunHostLaunchOrigin {
  const mountedOrigin = ExecutionRunHostLaunchOriginSchema.safeParse(ctx.executionRunLaunchOrigin);
  if (mountedOrigin.success) return mountedOrigin.data;
  const discussionSource = DiscussionSelectionSourceV1Schema.safeParse(ctx.sessionInputSource);
  if (discussionSource.success) return discussionSource.data;
  const source = SessionInputSourceSessionV1Schema.safeParse(ctx.sessionInputSource);
  if (source.success) {
    return { kind: 'session', sessionId: source.data.sourceSessionId };
  }
  if (ctx.surface === 'agent') {
    const sessionId = normalizeId(ctx.defaultSessionId);
    return sessionId ? { kind: 'session', sessionId } : { kind: 'external' };
  }
  if (ctx.surface === 'cli' || ctx.surface === 'mcp') {
    return { kind: 'external', source: ctx.surface };
  }
  return ctx.surface ? { kind: 'external', source: 'action' } : { kind: 'external' };
}

export function resolveWaitingExecutionRunLaunchOrigin(
  ctx: ActionExecutorContext,
  targetSessionId: string | null | undefined,
): ExecutionRunHostLaunchOrigin {
  const origin = resolveExecutionRunLaunchOrigin(ctx);
  const starter = readAdmittedAgentStarterV1(ctx);
  if (origin.kind === 'discussion') return origin;
  const { startedBy: _previousStarter, ...launchOrigin } = origin;
  if (!starter || (targetSessionId && targetSessionId !== starter.sessionId)
    || (starter.kind === 'session' && targetSessionId === null)) return launchOrigin;
  const startedBy = starter.requestLocalId === undefined ? {} : { requestLocalId: starter.requestLocalId };
  return starter.sessionId
    ? { ...(launchOrigin.kind === 'session' && launchOrigin.sessionId === starter.sessionId ? launchOrigin : {}), kind: 'session', sessionId: starter.sessionId, startedBy }
    : { ...(launchOrigin.kind === 'external' ? launchOrigin : {}), kind: 'external', startedBy };
}

/** The Run request stays public. The host's record of who started the Run travels beside it. */
export function separateHostLaunchOrigin<T extends Readonly<{ launchOrigin?: ExecutionRunHostLaunchOrigin }>>(request: T):
  Readonly<{ request: T; executionRunLaunchOrigin?: ExecutionRunHostLaunchOrigin }> {
  const origin = request.launchOrigin;
  if (!origin || origin.kind === 'discussion' || !origin.startedBy) return { request };
  const { startedBy: _startedBy, ...launchOrigin } = origin;
  return { request: { ...request, launchOrigin }, executionRunLaunchOrigin: origin };
}

export type ExecutionRunCallOptions = NonNullable<
  Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2]
>;

export function buildExecutionRunCallOptions(
  authority: ActionExecutorContext['authority'],
  serverId: string | null,
  signal?: AbortSignal,
  originSessionId?: string | null,
  targetMachineId?: string | null,
  permissionRequestStore?: unknown,
  workflowObservationSink?: unknown,
  actionContext?: ActionExecutorContext,
): ExecutionRunCallOptions | undefined {
  const origin = normalizeId(originSessionId);
  const target = normalizeId(actionContext?.admittedMachineTarget?.machineId ?? targetMachineId);
  const targetServerId = actionContext?.admittedMachineTarget?.serverId ?? serverId;
  const actionRequestId = normalizeId(actionContext?.actionRequestId);
  const actionCaller = actionContext?.actionCaller;
  const requesterWorkAttributionV1 = actionContext?.requesterWorkAttributionV1;
  const reviewedChildActionContext = readHostAdmittedReviewedChildV1(actionContext) ? actionContext : undefined;
  if (!targetServerId && !signal && !origin && !target
    && permissionRequestStore === undefined && workflowObservationSink === undefined
    && !actionContext?.admittedHostWorkflowRequester && !actionRequestId && !actionCaller && !authority && !requesterWorkAttributionV1 && !reviewedChildActionContext && !actionContext?.onTransportIssued
    && actionContext?.actionsSettings === undefined
    && actionContext?.approvalProfileId === undefined && actionContext?.approvalProfileTeamOrGroupDerived === undefined) return undefined;
  return {
    ...(actionContext ? { runtimeAccountContext: actionContext } : {}),
    ...(targetServerId ? { serverId: targetServerId } : {}),
    ...(origin ? { originSessionId: origin } : {}),
    ...(target ? { targetMachineId: target } : {}),
    ...(signal ? { signal } : {}),
    ...(actionContext?.onTransportIssued ? { onTransportIssued: actionContext.onTransportIssued } : {}),
    ...(permissionRequestStore === undefined ? {} : { permissionRequestStore }),
    ...(workflowObservationSink === undefined ? {} : { workflowObservationSink }),
    ...(actionRequestId ? { actionRequestId } : {}),
    ...(actionCaller ? { actionCaller } : {}),
    ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}),
    ...(reviewedChildActionContext ? { reviewedChildActionContext } : {}),
    ...(actionContext?.admittedHostWorkflowRequester
      ? { admittedHostWorkflowRequester: actionContext.admittedHostWorkflowRequester } : {}),
    ...(authority ? { authority } : {}),
    ...(actionContext?.surface ? { surface: actionContext.surface } : {}),
    ...(actionContext?.runtimeAccountId ? { runtimeAccountId: actionContext.runtimeAccountId } : {}),
    ...(actionContext?.callerInputConstraints ? { callerInputConstraints: actionContext.callerInputConstraints } : {}),
    ...(typeof actionContext?.callerPermissionMode === 'string' ? { effectiveCallerPermissionMode: actionContext.callerPermissionMode } : {}),
    ...(actionContext?.workspaceWrites ? { workspaceWrites: actionContext.workspaceWrites } : {}),
    ...(actionContext?.workflowTriggerAsk ? { workflowTriggerAsk: actionContext.workflowTriggerAsk } : {}),
    ...(actionContext?.approvalProfileId !== undefined ? { approvalProfileId: actionContext.approvalProfileId } : {}),
    ...(actionContext?.approvalProfileTeamOrGroupDerived !== undefined
      ? { approvalProfileTeamOrGroupDerived: actionContext.approvalProfileTeamOrGroupDerived } : {}),
    ...(actionContext?.externalActionCredential ? { externalActionCredential: actionContext.externalActionCredential } : {}),
    ...(actionContext?.externalActionExecutionAuthorization ? { externalActionExecutionAuthorization: actionContext.externalActionExecutionAuthorization } : {}),
    ...(actionContext?.externalActionTarget ? { externalActionTarget: actionContext.externalActionTarget } : {}),
    ...(actionCaller?.kind === 'workflowRun' ? { workflowRunId: actionCaller.runId } : {}),
  };
}

export async function checkDetachedExecutionRunProtocolV2(
  deps: Pick<ActionExecutorDeps, 'executionRunCheckProtocolV2'>,
  sessionId: string | null,
  opts: ExecutionRunCallOptions | undefined,
  requirement: Readonly<{
    startAndWait: boolean;
    exactInputResults?: boolean;
    runScopedAgentBindings?: boolean;
    secretReferenceOverlay?: boolean;
  }>,
): Promise<
  | Readonly<{ ok: true; opts: ExecutionRunCallOptions | undefined }>
  | Readonly<{ ok: false; errorCode: string; error: string; details?: unknown }>
> {
  // V2 is needed for any start-and-wait request, plus every detached control.
  // Ordinary Session-scoped immediate operations retain the V1 path.
  if (
    sessionId !== null
    && !requirement.startAndWait
    && requirement.exactInputResults !== true
    && requirement.runScopedAgentBindings !== true
    && requirement.secretReferenceOverlay !== true
  ) return { ok: true, opts };
  if (!deps.executionRunCheckProtocolV2) {
    return {
      ok: false,
      errorCode: 'execution_run_protocol_unsupported',
      error: 'execution_run_protocol_unsupported',
      ...(requirement.secretReferenceOverlay === true ? {
        details: {
          updateRequired: {
            kind: 'update_required',
            operation: 'execution.run.start',
            component: 'daemon',
            reason: 'execution_run_secret_reference_overlay_update_required',
          },
        },
      } : {}),
    };
  }
  const capability = await deps.executionRunCheckProtocolV2(sessionId, {
    detachedScope: sessionId === null,
    startAndWait: requirement.startAndWait,
    exactInputResults: requirement.exactInputResults === true,
    runScopedAgentBindings: requirement.runScopedAgentBindings === true,
    secretReferenceOverlay: requirement.secretReferenceOverlay === true,
  }, opts);
  if (!capability.ok) {
    return requirement.secretReferenceOverlay === true
      && capability.errorCode === 'execution_run_protocol_unsupported'
      ? {
          ...capability,
          details: {
            updateRequired: {
              kind: 'update_required',
              operation: 'execution.run.start',
              component: 'daemon',
              reason: 'execution_run_secret_reference_overlay_update_required',
            },
          },
        }
      : capability;
  }
  return {
    ok: true,
    opts: capability.exactMachineId
      ? { ...(opts ?? {}), exactMachineId: capability.exactMachineId }
      : opts,
  };
}

export function normalizeExecutionBackendOptionValue(value: string): string {
  const normalized = tryNormalizeExecutionBackendOptionValue(value);
  if (!normalized) {
    throw new Error('invalid_backend_target_option');
  }
  return normalized;
}

export function normalizeExecutionBackendTargetValue(value: string) {
  return parseBackendTargetKeyV2(BackendTargetKeyV2InputSchema.parse(normalizeExecutionBackendOptionValue(value)));
}

function doesTeamCredentialSelectionTargetBackend(
  selection: TeamCredentialProviderModelSelectionV1,
  backendTargetValue: string,
): boolean {
  const target = BackendTargetKeyV2InputSchema.safeParse(tryNormalizeExecutionBackendOptionValue(backendTargetValue));
  const selectedTarget = BackendTargetKeyV2InputSchema.safeParse(selection.agentTargetKey);
  return target.success && selectedTarget.success && target.data === selectedTarget.data;
}

export function resolveFanoutTeamCredentialModel(
  data: Readonly<Record<string, unknown>>,
  backendTargetValues: readonly string[],
): { ok: true; selection: TeamCredentialProviderModelSelectionV1 | null } | { ok: false } {
  if (data.teamCredentialModel === undefined) return { ok: true, selection: null };
  const parsed = TeamCredentialProviderModelSelectionV1Schema.safeParse(data.teamCredentialModel);
  if (
    !parsed.success
    || backendTargetValues.length !== 1
    || data.modelSelection !== undefined
    || (typeof data.modelId === 'string' && data.modelId.trim() !== parsed.data.modelId)
    || !doesTeamCredentialSelectionTargetBackend(parsed.data, backendTargetValues[0]!)
  ) {
    return { ok: false };
  }
  return { ok: true, selection: parsed.data };
}

export { resolveFanoutConnectedServicesSelections } from '../../connect/normalizeConnectedServiceSelectionInput.js';

export function buildAvailableExecutionBackendOptionKeys(value: unknown): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const option of normalizeResolvedOptions(value)) {
    if (option.disabled === true) continue;
    const canonicalKey = tryNormalizeExecutionBackendOptionValue(option.value);
    if (!canonicalKey) continue;
    const raw = normalizeId(option.value);
    if (raw) keys.add(raw);
    keys.add(canonicalKey);
    const selection = resolveExecutionBackendTargetSelectionForValue(option.value);
    if (selection?.backendTarget) {
      keys.add(buildBackendTargetKey(selection.backendTarget));
    }
  }
  return keys;
}

export function readReviewRunActionPayload(value: unknown): unknown {
  const transport = readRecord(value);
  const native = transport.ok === true && transport.data !== undefined ? transport.data : value;
  const host = readRecord(native);
  return host.ok === true && host.result !== undefined ? host.result : native;
}

type FanoutResultItem = Readonly<{
  key: string;
  ok: boolean;
  result?: unknown;
  errorCode?: string;
  error?: string;
  requestId?: string;
  failureCause?: ActionFailureCauseV1;
  effectAttempted?: boolean;
  details?: ReturnType<typeof withExecutionRunStartFailureDetails>;
}>;

function normalizeSuccessfulFanoutStartResult(result: unknown): unknown {
  const record = readRecord(result);
  if (
    record.ok === true
    && isRecord(record.data)
  ) {
    return record.data;
  }
  return result;
}

/** A refusal before anything was attempted made no Run, also when no Run owner was reached to say so. */
function readFailedStartRunCreation(result: unknown, effectAttempted: boolean | undefined, details: unknown) {
  if (hasExecutionRunStartIdentityEvidence(result)) return 'outcomeUnknown';
  return effectAttempted === false ? 'noRunCreated' : readExecutionRunStartRunCreation(details);
}

export function readFanoutStartError(result: unknown): Readonly<{
  errorCode?: string;
  error: string;
  requestId?: string;
  failureCause?: ActionFailureCauseV1;
  effectAttempted?: boolean;
  details: ReturnType<typeof withExecutionRunStartFailureDetails>;
}> {
  const record = readRecord(result);
  const returnedFailure = readActionFailureEnvelope(
    typeof record.errorCode !== 'string' && typeof record.code === 'string'
      ? { ...record, errorCode: record.code }
      : result,
    { treatReturnedErrorEnvelopeAsFailure: true },
  );
  const thrownFailure = !returnedFailure && result instanceof Error
    ? normalizeActionExecutorThrownError(result, 'execution.run.start', 'execution_run_failed')
    : null;
  const normalized = returnedFailure ?? thrownFailure;
  const errorCode =
    normalized?.errorCode
    ?? (typeof record.errorCode === 'string'
      ? String(record.errorCode)
      : typeof record.code === 'string'
          ? String(record.code)
          : undefined);
  const error =
    normalized?.error
    ?? (typeof record.error === 'string'
      ? String(record.error)
      : typeof record.message === 'string'
          ? String(record.message)
          : 'execution_run_failed');
  const details = normalized?.details !== undefined ? normalized.details : readFailureEnvelopeDetails(record);
  const projected = {
    error,
    ...(errorCode ? { errorCode } : {}),
    ...(normalized?.requestId !== undefined ? { requestId: normalized.requestId } : {}),
    ...(normalized?.failureCause !== undefined ? { failureCause: normalized.failureCause } : {}),
    ...(normalized?.effectAttempted !== undefined ? { effectAttempted: normalized.effectAttempted } : {}),
    details: withExecutionRunStartFailureDetails(details,
      readFailedStartRunCreation(result, normalized?.effectAttempted, details)),
  };
  return carryActionFailureDiagnostic(
    normalized ? carryActionFailureDiagnostic(projected, normalized) : projected,
    result,
  );
}

/** One Workflow request names its Run, so each further Run of that request also names its place. */
export function readFanoutPlace(context: Pick<ActionExecutorContext, 'actionCaller'>, index: number) {
  return context.actionCaller?.kind === 'workflowRun' && index > 0 ? { fanoutIndex: index } : {};
}

export async function fanoutStarts(params: Readonly<{
  keys: readonly string[];
  startOne: (key: string, index: number) => Promise<unknown>;
  recordActionOutputDiagnostic?: ActionExecutorDeps['recordActionOutputDiagnostic'];
}>): Promise<readonly FanoutResultItem[]> {
  const results = await Promise.all(
    params.keys.map(async (key, index): Promise<FanoutResultItem> => {
      try {
        const rawResult = await params.startOne(key, index);
        const normalizedResult = normalizeSuccessfulFanoutStartResult(rawResult);
        const claimsFailure = readRecord(rawResult).ok === false || readRecord(normalizedResult).ok === false;
        const result = claimsFailure
          ? readCompleteExecutionRunStartIdentity(rawResult) ?? normalizedResult
          : normalizedResult;
        const resultRecord = readRecord(result);
        if (resultRecord.ok === false) {
          const fanoutError = readFanoutStartError(result);
          return carryActionFailureDiagnostic({
            key,
            ok: false,
            ...fanoutError,
          }, fanoutError);
        }
        if (
          isRecord(result)
          && (
            typeof result.runId !== 'string'
            || typeof result.callId !== 'string'
            || typeof result.sidechainId !== 'string'
          )
        ) {
          const fanoutError = readFanoutStartError(result);
          return carryActionFailureDiagnostic({
            key,
            ok: false,
            ...fanoutError,
            details: withExecutionRunStartFailureDetails(undefined, 'outcomeUnknown'),
          }, fanoutError);
        }
        return { key, ok: true, result };
      } catch (error) {
        try {
          params.recordActionOutputDiagnostic?.({ source: 'action.execution_run.fanout.start', phase: 'action.execution_run.fanout.start', issues: [],
            failureCause: projectActionFailureCauseV1(error, 'action.execution_run.fanout.start', { allowUnknownErrorCode: false }) });
        } catch { /* Diagnostics cannot replace the fanout start outcome. */ }
        const failure = normalizeActionExecutorThrownError(error, 'action.execution_run.fanout.start');
        const details = failure.details !== undefined ? failure.details : readFailureEnvelopeDetails(readRecord(error));
        return carryActionFailureDiagnostic({
          key,
          ok: false,
          errorCode: failure.errorCode,
          error: failure.error,
          ...(failure.requestId !== undefined ? { requestId: failure.requestId } : {}),
          ...(failure.failureCause !== undefined ? { failureCause: failure.failureCause } : {}),
          ...(failure.effectAttempted !== undefined ? { effectAttempted: failure.effectAttempted } : {}),
          details: withExecutionRunStartFailureDetails(details,
            readFailedStartRunCreation(error, failure.effectAttempted, details)),
        }, failure);
      }
    }),
  );
  return results;
}

export function readCompleteExecutionRunStartIdentity(result: unknown): ExecutionRunStartResponse | null {
  const record = readRecord(result);
  const wrapperClaimsFailure = record.ok === false;
  const candidates = hasOwn(record, 'data')
    ? [record.data, result]
    : [result];
  for (const candidate of candidates) {
    const candidateRecord = readRecord(candidate);
    const identity = ExecutionRunStartResponseSchema.safeParse({
      runId: candidateRecord.runId,
      callId: candidateRecord.callId,
      sidechainId: candidateRecord.sidechainId,
    });
    if (!identity.success) continue;
    if (wrapperClaimsFailure || candidateRecord.ok === false) return identity.data;
    const response = ExecutionRunStartResponseSchema.safeParse(candidate);
    return response.success ? response.data : identity.data;
  }
  return null;
}

export function hasExecutionRunStartIdentityEvidence(result: unknown): boolean {
  const record = readRecord(result);
  const candidates = hasOwn(record, 'data')
    ? [record.data, result]
    : [result];
  return candidates.some((candidate) => {
    const candidateRecord = readRecord(candidate);
    return hasOwn(candidateRecord, 'runId')
      || hasOwn(candidateRecord, 'callId')
      || hasOwn(candidateRecord, 'sidechainId');
  });
}

export function classifyExecutionRunStartFailure(
  result: ActionExecuteFailure,
  runCreation: 'noRunCreated' | 'outcomeUnknown',
  error?: unknown,
): ActionExecuteFailure {
  return carryActionFailureDiagnostic({
    ...result,
    details: withExecutionRunStartFailureDetails(result.details, runCreation,
      error === undefined ? undefined : readUnexpectedActionErrorDiagnosticV1(error).errorClass),
  }, error ?? result);
}

export function classifyExecutionRunStartPreDispatchFailure(
  actionId: ActionId,
  result: ActionExecuteFailure,
): ActionExecuteFailure {
  if (actionId !== 'execution.run.start') return result;
  const classified = classifyExecutionRunStartFailure(result, 'noRunCreated');
  if (result.errorCode !== 'action_interactive_review_required') return classified;
  // The receiving presenter retries with exactly the review returned before dispatch.
  const { approvalProfile, review, reviewDigest } = readRecord(result.details);
  return carryActionFailureDiagnostic({ ...classified, details: {
    ...readRecord(classified.details),
    ...(approvalProfile !== undefined ? { approvalProfile } : {}),
    ...(review !== undefined ? { review } : {}),
    ...(reviewDigest !== undefined ? { reviewDigest } : {}),
  } }, classified);
}

export function parseExecutionRunWaitResult(result: unknown): ReturnType<typeof ExecutionRunWaitResultSchema.safeParse> {
  const record = readRecord(result);
  // Transport failures may carry service-private diagnostics. Keep the public
  // wait disposition closed while successful observations retain the exact
  // canonical `execution.run.get` projection returned by the shared waiter.
  if (record.ok === false && typeof record.code === 'string') {
    return ExecutionRunWaitResultSchema.safeParse({ ok: false, code: record.code });
  }
  return ExecutionRunWaitResultSchema.safeParse(result);
}

export function isExecutionRunWaitCancellation(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true
    || (error instanceof Error && error.name === 'AbortError')
    || readRecord(error).name === 'AbortError';
}
