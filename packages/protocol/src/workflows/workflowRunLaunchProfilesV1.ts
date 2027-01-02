import type { prepareWorkflowReplaySourceV1 } from '../actions/executor/workflowRunActions.js';
import type { openRunStartChoicesReceiptV1 } from '../execution/runs/runStartChoicesReceiptV1.js';
import type { WorkflowRunOriginSelectionV1 } from '../sessions/creation/sessionRequesterBootstrapV1.js';
import { readBackgroundRunAgentTargetV1, readRunConnectedServiceSelectionV1 } from '../execution/runs/runPrimitives.js';
import { SessionSpawnNewMachineActionInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import type { prepareRestrictedStartContentOmissionsV1 } from '../sessions/creation/restrictedSessionStartValuesV1.js';
import { projectAgentConnectedAccountPurposeDefaultsToSessionBindings } from '../account/settings/connectedServicesSettings.js';
import type { MaterializedWorkflowLeafV1 } from '../account/settings/admitAgentStartV1.js';
import type { ReadKeptWorkflowSignInsV1 } from '../automations/automationArmedWorkflowMaterialV1.js';
import type { WorkflowTriggerContextV1 } from '../automations/automationWorkflowRecipeSchemaV2.js';
import { ACTION_INVOKE_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1, isExecutionRunStartActionIdV1, isReviewAgentRunActionIdV1, isSessionSpawnNewActionIdV1 } from '../actions/actionIds.js';
import { projectActionWorkflowSelectionInputV1, resolveActionAgentStartRequestsV1 } from '../actions/executor/agentStartAdmission.js';
import { AgentExecutionTargetV1Schema, type AgentExecutionTargetV1 } from '../agents/executionTargetV1.js';
import { backendTargetKeysMatch, buildBackendTargetKeyV2, parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { ConnectedServiceBindingsV2IngressSchema, type ConnectedServiceBindingsV2 } from '../connect/connectedServiceBindings.js';
import { readReviewEnginePresetIdV1, readReviewReviewerListsV1, ReviewReviewerSelectionV1Schema } from '../reviews/reviewStart.js';
import { isContributedActionRoot } from '../plugins/actions/qualifiedActionId.js';
import { parseQualifiedPluginContributionKey } from '../plugins/contributionIdentity.js';
import { readRoleEngineSessionModelSelectionV1 } from '../prompts/roles/roleArtifactV1.js';
import { readRequesterWorkflowRoleSelectionV1, type RequesterRolesV1 } from '../prompts/roles/requesterRolesV1.js';
import { resolveRoleSelectionV1 } from '../prompts/roles/resolveRoleSelectionV1.js';
import type { ProviderConnectionId } from '../providers/ids.js';
import { readSessionModelRefProviderConnectionId } from '../providers/selection/projection.js';
import { PersonalSessionModelRefSchema, SessionModelSelectionSchema, type SessionModelSelection } from '../providers/selection/v2.js';
import { TeamCredentialProviderModelSelectionV1Schema } from '../teams/credentials/providerModelSelectionV1.js';
import { readAuthoredSessionModelSelection, type SessionTeamCredentialBindingIntentListV1 } from '../teams/credentials/sessionBindingIntentV1.js';
import { projectSessionStartPresetV1 } from '../sessions/creation/resolveSessionStartV1.js';
import type { WorkflowJobPresetWorkSettingsV1 } from '../sessions/workStartPreferencesV1.js';
import { readLeveledSettingChoiceV1 } from '../teams/leveledSettingsV1.js';
import type { AiLaunchProfile } from '../profiles/read.js';
import type { RestrictedStartLaunchProfileV1, RestrictedWorkflowOwnAgentStartV1 } from '../sessions/creation/restrictedSessionStartValuesV1.js';
import type { ArmedWorkflowCopyV1 } from './armedWorkflowCopyV1.js';
import { readBackgroundRunSignInNeedsV1, readWorkflowStepDefaultAccountAgentV1, type WorkflowPoolModelChoiceV1, type WorkflowSignInNeeds } from './workflowRunSignInsV1.js';
import { getBuiltInApprovalProfileV1, parseApprovalProfileIdV1, resolveWorkflowApprovalProfileSelectionV1, workflowStepWritesIntoExistingSessionV1,
  type WorkflowApprovalProfileSelectionV1 } from '../actions/approvalProfiles.js';
import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { readExternalActionRequesterAccountContentDemandV1 } from '../actions/actionSpecs.js';
import { isAgentStartActionV1 } from '../actions/agentStartActions.js';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { MachineSetupApplyInputV1Schema, machineSetupTargetHasApps, readMachineSetupNativeTarget, type MachineSetupApplyTargetV1 } from '../machines/managed/actionsV1.js';
import type { MachineAccessRoleV1 } from '../machines/machineAccessV1.js';
import { hasOnlyLocalSetupSources } from '../machines/setup/machineSetupSourcesV1.js';
import { readHeldWorkflowSetupRefusalV1 } from './workflowSessionContentPlacementV1.js';
import { normalizeAuthoredExecutableParticipantSelectionV1 } from '../discussions/executableParticipants.js';
import { readRecord } from '../inputs/inputRecords.js';
import { StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import { SecretReferenceOverlayV1Schema } from '../profiles/secretReferenceOverlayV1.js';
import { SessionSpawnEnvironmentVariablesV2Schema } from '../sessions/creation/sessionSpawnNewSelectionV2.js';
import { readWorkflowFullReplayRequestV1, readWorkflowStartRunsV1, readWorkflowRunMaterializationSourceV1, WorkflowRunSourceV1Schema, type WorkflowRunStartRequestV1 } from './actionsV1.js';
import { resolveBuiltinWorkflowDefinitionV1 } from './builtins/catalog.js';
import { readSessionWorkSuggestionRecipeV1, readWorkflowFixedReadActionAccountRefV1 } from './builtins/sessionWorkSuggestion.js';
import { bindWorkflowLeafInputsV1 } from './materializeWorkflowAcceptedSnapshotV1.js';
import { WorkflowDefinitionArtifactBodyV1ReadSchema, type WorkflowMaterializedLeafV1 } from './workflowDefinitionV1.js';
import { parseWorkflowDefinitionRefV1 } from './workflowDefinitionRefV1.js';
import { collectWorkflowLeavesV1 } from './workflowDestinationsV1.js';
import { readWorkflowValuePathV1 } from './workflowReferenceV1.js';
import type { projectRunStartEnvironmentSelectorV1 } from './workflowRunSignInsV1.js';
import type { WorkflowRunSavedSourceV1 } from './workflowRunSourcesV1.js';
import {
  readWorkflowEngineChoiceV1, resolveWorkflowEngineSelectionV1, resolveWorkflowStepSelectionV1,
  workflowActionSelectionOverridesEngineV1, WorkflowStepSelectionErrorV1, type ResolveWorkflowStepSelectionV1Input,
  type WorkflowResolvedStepSelectionV1,
} from './workflowStepSelectionV1.js';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from './workflowV1.js';

type WorkflowLaunchSelection = Parameters<typeof projectRunStartEnvironmentSelectorV1>[0];

function readParticipantLaunch(selection: NonNullable<ReturnType<typeof normalizeAuthoredExecutableParticipantSelectionV1>> | undefined): WorkflowLaunchSelection | undefined {
  if (selection?.kind === 'agent' && selection.choice.kind === 'preset') return { profileId: selection.choice.presetId };
  if (selection?.kind === 'model') return selection.launch;
}

function resolveWorkflowActionStart(choice: Extract<WorkflowStartChoice, { kind: 'action' }>,
  selection: WorkflowResolvedStepSelectionV1 = resolveWorkflowStepSelectionV1({ ...choice.selection, purpose: 'authoring' }).selection) {
  return resolveActionAgentStartRequestsV1({ actionId: choice.actionId, input: choice.input, context: {}, baseline: {},
    effectiveSelection: { selection, overrideEngine: workflowActionSelectionOverridesEngineV1(choice.selection.defaults, choice.selection.step) } });
}

function readEffectiveReviewRoster(input: Readonly<Record<string, unknown>>) {
  const reviewersFrom = (source: Readonly<Record<string, unknown>>) =>
    Array.isArray(source.reviewers) ? source.reviewers.map(readRecord) : [];
  return readReviewReviewerListsV1({ reviewers: reviewersFrom(input),
    steps: Array.isArray(input.steps) ? input.steps.map(step => ({ reviewers: reviewersFrom(readRecord(step)) })) : undefined }).flat();
}

function readSavedReviewAgent(reviewer: Readonly<Record<string, unknown>>) {
  const agent = reviewer.kind === 'agent' ? ReviewReviewerSelectionV1Schema.safeParse(reviewer).data : undefined;
  return agent?.kind === 'agent' ? agent : undefined;
}

function readSpawnLaunchFields(launch: Readonly<Record<string, unknown>>): WorkflowLaunchSelection {
  return { profileId: typeof launch.profileId === 'string' ? launch.profileId : undefined,
    secretReferenceOverlay: SecretReferenceOverlayV1Schema.safeParse(launch.secretReferenceOverlay).data,
    environmentVariables: SessionSpawnEnvironmentVariablesV2Schema.safeParse(launch.environmentVariables).data };
}

type WorkflowStartChoice =
  | { kind: 'step'; selection: ResolveWorkflowStepSelectionV1Input }
  | { kind: 'participant'; participant: NonNullable<ReturnType<typeof normalizeAuthoredExecutableParticipantSelectionV1>> }
  | { kind: 'action'; actionId: string; input: NonNullable<WorkflowMaterializedLeafV1['actionInput']>; selection: ResolveWorkflowStepSelectionV1Input };

type WorkflowDefinitionChoices = Readonly<{
  root: WorkflowDefinitionV1;
  inputs?: unknown;
  read: (ref: string) => WorkflowDefinitionV1 | undefined;
}>;

/** Read the same root and embedded definitions for both Presets and sign-ins. */
function readWorkflowRunDefinitionChoicesV1(input: Readonly<{
  request: Readonly<{ source: unknown; inputs?: unknown }>;
  savedSources: readonly WorkflowRunSavedSourceV1[];
}>): WorkflowDefinitionChoices | undefined {
  const saved = new Map<string, WorkflowDefinitionV1>();
  for (const { artifactId, body } of input.savedSources) {
    try {
      const row = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(JSON.parse(body));
      if (row.success) saved.set(artifactId, row.data.definition);
    } catch { /* The receiving materializer reports an unreadable definition. */ }
  }
  const parsed = WorkflowRunSourceV1Schema.safeParse(input.request.source);
  const source = parsed.data && readWorkflowRunMaterializationSourceV1(parsed.data);
  const frozen = source?.kind === 'inline' ? source.frozenChildren : undefined;
  const read = (ref: string) => {
    if (frozen !== undefined) return frozen[ref];
    const address = parseWorkflowDefinitionRefV1(ref);
    return address?.kind === 'artifact' ? saved.get(address.artifactId)
      : address?.kind === 'builtin' ? resolveBuiltinWorkflowDefinitionV1(address.id)?.definition : undefined;
  };
  if (source && readWorkflowFullReplayRequestV1(source)) return undefined;
  const root = source?.kind === 'saved' ? saved.get(source.definitionId)
    : source?.kind === 'catalog' ? read(source.workflow)
    : WorkflowDefinitionV1Schema.safeParse(readRecord(input.request.source).definition ?? input.request.source).data;
  return root ? { root, inputs: input.request.inputs, read } : undefined;
}

/** The Home mints authored Actions and the Session birth performed by an Agent step. */
export function listRestrictedWorkflowStepActionIdsV1({ root, read }: Pick<WorkflowDefinitionChoices, 'root' | 'read'>): readonly string[] {
  const definitions = new Set([root]);
  const actionIds = new Set<string>();
  for (const definition of definitions) {
    for (const leaf of collectWorkflowLeavesV1(definition)) {
      if (leaf.kind === 'step') actionIds.add(SESSION_SPAWN_NEW_ACTION_ID_V1);
      if (leaf.kind === 'action') actionIds.add(leaf.actionId);
      if (leaf.kind === 'workflow') {
        const child = read(leaf.workflowRef);
        if (child) definitions.add(child);
      }
    }
  }
  return [...actionIds].sort();
}

export function readRestrictedWorkflowRunStepActionIdsV1(
  input: Parameters<typeof readWorkflowRunDefinitionChoicesV1>[0],
): readonly string[] | undefined {
  const choices = readWorkflowRunDefinitionChoicesV1(input);
  return choices && listRestrictedWorkflowStepActionIdsV1(choices);
}

export function readWorkflowRunApprovalProfileIdsV1(input: Parameters<typeof readWorkflowRunDefinitionChoicesV1>[0]): readonly string[] {
  const choices = readWorkflowRunDefinitionChoicesV1(input);
  return choices ? readWorkflowDefinitionApprovalProfileIdsV1(choices) : [];
}

/** The outside computer gets only the custom policies its accepted leaves can select. */
export function readWorkflowDefinitionApprovalProfileIdsV1(
  { root, read }: Pick<WorkflowDefinitionChoices, 'root' | 'read'>,
  admitted?: WorkflowApprovalProfileSelectionV1,
): readonly string[] {
  const ids = new Set<string>();
  const visited = new Set<WorkflowDefinitionV1>();
  const visit = (definition: WorkflowDefinitionV1) => {
    if (visited.has(definition)) return;
    visited.add(definition);
    for (const leaf of collectWorkflowLeavesV1(definition)) {
      if (leaf.kind === 'workflow') {
        const child = read(leaf.workflowRef);
        if (child) visit(child);
        continue;
      }
      if (leaf.kind !== 'action' && leaf.kind !== 'step') continue;
      const selection = { admitted, step: leaf.execution?.approvalProfileId, workflow: definition.defaults.approvalProfileId };
      const add = ({ profileId }: WorkflowApprovalProfileSelectionV1) => {
        const savedId = parseApprovalProfileIdV1(profileId).profileId;
        if (savedId && !getBuiltInApprovalProfileV1(savedId)) ids.add(savedId);
      };
      add(resolveWorkflowApprovalProfileSelectionV1(selection));
      // A step can bind to an existing Session at admission; its authored policy can then override the trigger.
      if (leaf.kind === 'step' && (leaf.execution?.conversation ?? definition.defaults.conversation ?? leaf.execution?.participant ?? definition.defaults.participant)) {
        add(resolveWorkflowApprovalProfileSelectionV1({ ...selection, writesIntoExistingSession: true }));
      }
    }
  };
  visit(root);
  return [...ids];
}

/** The runnable operands whose choices are already known on the sending device. */
function visitWorkflowDefinitionStartChoicesV1({ root, inputs, read }: WorkflowDefinitionChoices,
  consume: (definition: WorkflowDefinitionV1, choice: WorkflowStartChoice, leafPath: readonly string[]) => void,
  inspectAction?: (step: { blockId: string; blockTitle?: string; actionId: string; input: WorkflowMaterializedLeafV1['actionInput'] }) => void): void {
  const visit = (definition: WorkflowDefinitionV1, supplied: Readonly<Record<string, JsonValue>>, parents: ReadonlySet<WorkflowDefinitionV1>, parentPath: readonly string[]) => {
    const inputs = { ...Object.fromEntries(definition.inputs.flatMap(field => field.default === undefined ? [] : [[field.name, field.default]])), ...supplied };
    const existing = new Set<string>();
    for (const leaf of collectWorkflowLeavesV1(definition)) {
      const leafPath = [...parentPath, leaf.id];
      if (leaf.kind === 'workflow') {
        const child = read(leaf.workflowRef);
        if (child && child !== definition && !parents.has(child)) {
          for (const values of bindWorkflowLeafInputsV1(definition, leaf, { inputs }, 'definition')) {
            visit(child, values, new Set([...parents, definition]), leafPath);
          }
        }
        continue;
      }
      if (leaf.kind !== 'step' && leaf.kind !== 'action') continue;
      const defaults = definition.defaults;
      const selection = { defaults, step: leaf.execution, inputs };
      if (leaf.kind === 'action') {
        const actionId = leaf.actionId;
        const startsAgent = isAgentStartActionV1(actionId);
        if (inspectAction || startsAgent) {
          for (const input of bindWorkflowLeafInputsV1(definition, leaf, { inputs }, 'definition')) {
            if (startsAgent) consume(definition, { kind: 'action', actionId, input, selection }, leafPath);
            else inspectAction?.({ blockId: leaf.id, blockTitle: leaf.name, actionId, input });
          }
        }
        continue;
      }
      const participant = leaf.execution?.participant ?? defaults.participant;
      if (participant) {
        const values = participant.kind === 'input' ? [inputs[participant.name]]
          : participant.roster !== undefined ? inputs[participant.roster]
          : bindWorkflowLeafInputsV1(definition, { id: leaf.id, input: { value: { kind: 'item', field: 'value' } } },
            { inputs }, 'definition').map(bound => bound.value);
        if (Array.isArray(values)) for (const value of values) {
          const selected = normalizeAuthoredExecutableParticipantSelectionV1(value === undefined
            ? undefined : readWorkflowValuePathV1(value, participant.path ?? []));
          if (selected) consume(definition, { kind: 'participant', participant: selected }, leafPath);
          if (selected?.kind === 'session') existing.add(leaf.id);
        }
        continue;
      }
      const conversation = leaf.execution?.conversation ?? defaults.conversation;
      if (workflowStepWritesIntoExistingSessionV1(conversation, producer => existing.has(producer))) {
        existing.add(leaf.id);
        continue;
      }
      const engine = readWorkflowEngineChoiceV1(defaults, leaf.execution);
      if (engine && 'kind' in engine && engine.kind === 'item') {
        for (const { value } of bindWorkflowLeafInputsV1(definition, { id: leaf.id, input: { value: { kind: 'item', field: 'value' } } },
          { inputs }, 'definition')) {
          consume(definition, { kind: 'step', selection: { ...selection, itemValue: value } }, leafPath);
        }
      } else {
        consume(definition, { kind: 'step', selection }, leafPath);
      }
    }
  };
  const supplied = Object.fromEntries(Object.entries(readRecord(inputs)).flatMap(([name, value]) => {
    const parsed = StrictJsonValueSchema.safeParse(value);
    return parsed.success ? [[name, parsed.data]] : [];
  }));
  visit(root, supplied, new Set(), []);
}

/** Whether a computer can apply this Setup for another person from the request alone, without anything from their Account. */
export function isMachineSetupIndependentOfRequesterAccountV1(setup: MachineSetupApplyTargetV1): boolean {
  return !setup.candidatePreset && !setup.preset && !setup.repair
    && !machineSetupTargetHasApps(setup) && hasOnlyLocalSetupSources(setup.sources)
    && !setup.sources.some(source => readHeldWorkflowSetupRefusalV1(source.setup));
}

/** Someone who may manage the computer can apply reviewed, install-only Setup on it without Account content. */
export function doesRestrictedWorkflowStepNeedRequesterAccountV1(
  request: Parameters<typeof readExternalActionRequesterAccountContentDemandV1>[0]
    & { machineId: string; machineRole: MachineAccessRoleV1 | undefined },
): boolean {
  if (request.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1 && request.machineRole === 'manage') {
    const input = MachineSetupApplyInputV1Schema.safeParse(request.input);
    const setup = input.success ? readMachineSetupNativeTarget(input.data) : undefined;
    // Without exclusions, or with removals, the computer would first need another review.
    if (setup?.machineId === request.machineId && setup.exclusions !== undefined && setup.removeItemKeys === undefined
      && isMachineSetupIndependentOfRequesterAccountV1(setup)) return false;
  }
  return Boolean(readExternalActionRequesterAccountContentDemandV1(request));
}

/** Check known Action operands while the requester can still select a computer with Account access. */
export function readRestrictedWorkflowActionRefusalV1(
  input: (Readonly<{ request: Parameters<typeof readWorkflowRunDefinitionChoicesV1>[0]['request']; savedSources?: readonly WorkflowRunSavedSourceV1[] }>
    | { choices: WorkflowDefinitionChoices }) & { machineId: string; machineRole: MachineAccessRoleV1 | undefined },
): ActionExecuteFailure | undefined {
  if ('request' in input) {
    const source = readRecord(input.request.source);
    if ((source.kind === 'repo' || source.kind === 'catalog') && parseWorkflowDefinitionRefV1(source.workflow)?.kind === 'repo') {
      return { ok: false, errorCode: 'requester_account_material_unavailable',
        error: 'A Workflow file needs Full access to this computer. Save the Workflow to your Library, or choose a computer with Full access.',
        effectAttempted: false };
    }
  }
  const choices = 'choices' in input ? input.choices : input.savedSources
    ? readWorkflowRunDefinitionChoicesV1({ request: input.request, savedSources: input.savedSources }) : undefined;
  if (!choices) return undefined;
  let refusal: ActionExecuteFailure | undefined;
  const target = { kind: 'machine' as const, machineId: input.machineId };
  visitWorkflowDefinitionStartChoicesV1(choices, () => {}, step => {
    if (refusal) return;
    const contributed = isContributedActionRoot(step.actionId);
    if (!contributed && !doesRestrictedWorkflowStepNeedRequesterAccountV1({ ...step, machineId: input.machineId, machineRole: input.machineRole, target })) return;
    refusal = { ok: false, errorCode: 'requester_account_material_unavailable',
      error: `Workflow step "${step.blockTitle ?? step.blockId}" needs your Account. Choose your own computer with Full access.`,
      effectAttempted: false, details: { blockId: step.blockId, ...(step.blockTitle ? { blockTitle: step.blockTitle } : {}),
        actionId: contributed ? ACTION_INVOKE_ACTION_ID_V1 : step.actionId } };
  });
  return refusal;
}

type AcceptedWorkflowStarts = Readonly<{
  acceptedStarts: readonly MaterializedWorkflowLeafV1[];
  override?: Readonly<{
    selection: ResolveWorkflowStepSelectionV1Input;
    executionTarget: NonNullable<WorkflowRunStartRequestV1['executionTarget']>;
  }>;
}>;

/** The selections of new Sessions and detached Runs, drawn from the operands that start them. */
export function readWorkflowRunLaunchSelectionsV1(
  input: Parameters<typeof readWorkflowRunDefinitionChoicesV1>[0] | AcceptedWorkflowStarts,
): readonly WorkflowLaunchSelection[] {
  if ('acceptedStarts' in input) {
    const selections = input.acceptedStarts.map(({ facts }) => readSpawnLaunchFields(facts));
    if (input.override) selections.push(readSpawnLaunchFields(resolveWorkflowStepSelectionV1({
      ...input.override.selection, purpose: 'authoring',
    }).selection));
    return selections.filter(selection => selection.profileId || selection.secretReferenceOverlay);
  }
  const choices = readWorkflowRunDefinitionChoicesV1(input);
  return choices ? readWorkflowDefinitionLaunchSelectionsV1(choices) : [];
}

export function projectWorkflowJobPresetWorkSettingsV1(profile: AiLaunchProfile | null): WorkflowJobPresetWorkSettingsV1 | undefined {
  const settings = profile ? projectSessionStartPresetV1(profile).settings : undefined;
  const bigWork = readLeveledSettingChoiceV1(settings, 'coordinationBigWork');
  const saveAsTasks = readLeveledSettingChoiceV1(settings, 'coordinationSaveAsTasks');
  if (!bigWork && !saveAsTasks) return undefined;
  // A null preserves the existing repair notice without carrying the unreadable value.
  return {
    ...(bigWork ? { coordinationBigWork: bigWork.ok ? bigWork.value : null } : {}),
    ...(saveAsTasks ? { coordinationSaveAsTasks: saveAsTasks.ok ? saveAsTasks.value : null } : {}),
  };
}

type WorkflowReplayLaunchSource = Awaited<ReturnType<typeof prepareWorkflowReplaySourceV1>>;
type WorkflowLaunchSources = Readonly<{
  request: WorkflowSignInRequest;
  savedSources: readonly WorkflowRunSavedSourceV1[];
}>;

export function readWorkflowReplayStartRequestV1(request: WorkflowSignInRequest, replay: WorkflowReplayLaunchSource): WorkflowSignInRequest {
  const replacement = replay?.replacementReview;
  const start = replay?.selectedRepeat ? { ...request, ...replay.selectedRepeat }
    : replacement ? { source: { kind: 'inline', definition: replacement.definition }, inputs: replacement.inputs } : request;
  return replay?.roleOverrides === undefined ? start : { ...start, roleOverrides: replay.roleOverrides };
}

export function readWorkflowReplaySignInChoicesV1(sources: WorkflowLaunchSources, replay: WorkflowReplayLaunchSource) {
  return replay?.signInChoices ?? { ...sources, request: readWorkflowReplayStartRequestV1(sources.request, replay) };
}

export function readWorkflowStartLaunchChoicesV1(input: WorkflowLaunchSources & Readonly<{
  replay: WorkflowReplayLaunchSource;
  originalChoices?: ReturnType<typeof openRunStartChoicesReceiptV1>;
  reviewId?: string;
  restricted: boolean;
}>) {
  const source = WorkflowRunSourceV1Schema.safeParse(input.request.source).data;
  const replay = source && readWorkflowFullReplayRequestV1(source);
  const review = input.originalChoices?.find(choice => 'reviewId' in choice);
  const reviewId = input.reviewId ?? readWorkflowStartRunsV1(input.request)?.reviewId;
  const originalReview = review?.reviewId === reviewId ? review : undefined;
  const reuseOriginalChoices = Boolean(replay && !replay.steps && !input.replay?.replacementReview);
  // A frozen Restricted start can outlive a removed Preset if it has no secrets to reopen.
  const frozenRestrictedStart = input.restricted && Boolean(input.replay?.signInChoices);
  const choices = reuseOriginalChoices ? undefined
    : readWorkflowRunDefinitionChoicesV1({ ...input, request: readWorkflowReplayStartRequestV1(input.request, input.replay) });
  const selectedLaunches = replay && reuseOriginalChoices
    ? (replay.intent !== 'another_round' || originalReview ? input.originalChoices ?? [] : [])
      .filter(choice => 'selector' in choice)
      .map(choice => ({ ...choice, allowMissingProfile: frozenRestrictedStart && Object.keys(choice.sources).length === 0 }))
    : (choices ? readWorkflowDefinitionLaunchSelectionsV1(choices) : [])
      .map(selector => ({ selector, sources: undefined, allowMissingProfile: false }));
  const jobPresetId = input.restricted ? choices?.root.defaults.profileId : undefined;
  return { selectedLaunches, reuseOriginalChoices, originalReview, jobPresetId };
}

export function readWorkflowDefinitionLaunchSelectionsV1(input: WorkflowDefinitionChoices): readonly WorkflowLaunchSelection[] {
  const launches: WorkflowLaunchSelection[] = [];
  visitWorkflowDefinitionStartChoicesV1(input, (_definition, choice) => {
    const add = (selection: WorkflowLaunchSelection | undefined) => {
      if (selection?.profileId || selection?.secretReferenceOverlay) launches.push(selection);
    };
    if (choice.kind === 'participant') add(readParticipantLaunch(choice.participant));
    else if (choice.kind === 'step') add(resolveWorkflowStepSelectionV1({ ...choice.selection, purpose: 'authoring' }).selection);
    else if (isSessionSpawnNewActionIdV1(choice.actionId)) {
      const { selection } = resolveWorkflowStepSelectionV1({ ...choice.selection, purpose: 'authoring' });
      add(readSpawnLaunchFields(projectActionWorkflowSelectionInputV1(choice.actionId, choice.input, selection)));
    } else if (isReviewAgentRunActionIdV1(choice.actionId)) {
      const start = resolveWorkflowActionStart(choice);
      if (!start.ok) {
        for (const request of start.knownRequests ?? []) {
          if (request.kind === 'execution_run' || request.kind === 'spawn_new') add(readSpawnLaunchFields(request.facts));
        }
        if (start.knownFacts) add(readSpawnLaunchFields(start.knownFacts));
      }
      const fields = start.ok ? start.effectiveInput : choice.input;
      for (const reviewer of readEffectiveReviewRoster(fields)) {
        const profileId = readReviewEnginePresetIdV1({ launchProfileId: fields.launchProfileId }, { launchProfileId: reviewer.launchProfileId });
        add(reviewer.kind === 'engine' ? readSpawnLaunchFields({ ...reviewer, profileId,
          secretReferenceOverlay: reviewer.secretReferenceOverlay ?? fields.secretReferenceOverlay })
          : reviewer.kind === 'model' ? readSpawnLaunchFields(readRecord(reviewer.launch)) : readParticipantLaunch(readSavedReviewAgent(reviewer)));
      }
    } else if (isExecutionRunStartActionIdV1(choice.actionId) || choice.actionId === SUBAGENTS_DELEGATE_START_ACTION_ID_V1) {
      const { selection } = resolveWorkflowStepSelectionV1({ ...choice.selection, purpose: 'authoring' });
      const fields = projectActionWorkflowSelectionInputV1(choice.actionId, choice.input, selection);
      const launch = readSpawnLaunchFields({ ...fields, profileId: fields.presetId ?? fields.launchProfileId });
      // A Run in an open Session uses that Session's values; only the Workflow's own Preset is still opened for its rules.
      if (typeof fields.sessionId !== 'string' || launch.profileId === selection.profileId) add(launch);
    }
  });
  return launches;
}

type WorkflowSignInRequest = Readonly<{
  source: unknown;
  inputs?: unknown;
  roleOverrides?: WorkflowRunStartRequestV1['roleOverrides'];
  executionTarget?: WorkflowRunStartRequestV1['executionTarget'];
}>;

type WorkflowRunSignInNeeds = WorkflowSignInNeeds & Readonly<{
  startAgentTargets: ReadonlyMap<string, AgentExecutionTargetV1>;
  stepAgentDefinitionIds: ReadonlySet<string>;
  restrictedOwnAgentStarts: readonly RestrictedWorkflowOwnAgentStartV1[];
  permissionDefaultAgentTargetKeys: ReadonlySet<string>;
  poolModelChoices: readonly WorkflowPoolModelChoiceV1[];
}>;

/** Use the same defaults when selecting what to lend and when freezing the Step. */
export function projectWorkflowRunOriginSelectionV1(origin: WorkflowRunOriginSelectionV1) {
  const { profileId, connectedServices, memoryEnabled, roleIds: _roles, ...defaultEngine } = origin;
  return { defaultEngine, defaultProfileId: profileId, defaultConnectedServices: connectedServices, defaultMemoryEnabled: memoryEnabled };
}

/** Account material for the concrete starts the sender knows about. */
export function readWorkflowRunSignInNeedsV1(input: Readonly<{
  launchProfiles?: readonly RestrictedStartLaunchProfileV1[];
  originSelection?: WorkflowRunOriginSelectionV1;
  roles?: RequesterRolesV1;
}> & (Readonly<{
  request: WorkflowSignInRequest;
  savedSources: readonly WorkflowRunSavedSourceV1[];
  readChild?: (ref: string) => WorkflowDefinitionV1 | undefined;
}> | AcceptedWorkflowStarts)): WorkflowRunSignInNeeds {
  const agentTargets = new Map<string, AgentExecutionTargetV1>();
  const startAgentTargets = new Map<string, AgentExecutionTargetV1>();
  const stepAgentDefinitionIds = new Set<string>();
  const restrictedOwnAgentStarts: RestrictedWorkflowOwnAgentStartV1[] = [];
  const permissionDefaultAgentTargetKeys = new Set<string>();
  const defaultServiceIdsByAgentTargetKey = new Map<string, ReadonlySet<string>>();
  const connectedServices: ConnectedServiceBindingsV2[] = [];
  const poolModelChoices: WorkflowPoolModelChoiceV1[] = [];
  const providerConnectionIds = new Set<ProviderConnectionId>();
  const roleIds = new Set(input.originSelection?.roleIds);
  const addAgent = (target: AgentExecutionTargetV1, usesDefault: boolean, named?: ReadonlySet<string>) => {
    const key = buildBackendTargetKeyV2(target);
    startAgentTargets.set(key, target);
    if (!usesDefault) return;
    const previous = defaultServiceIdsByAgentTargetKey.get(key);
    if (!named) defaultServiceIdsByAgentTargetKey.delete(key);
    else if (!agentTargets.has(key) || previous) defaultServiceIdsByAgentTargetKey.set(key, new Set([...(previous ?? []), ...named]));
    agentTargets.set(key, target);
  };
  const readTargetKey = (key: string) => {
    const targetKey = readBackendTargetKeyV2(key);
    return targetKey ? parseBackendTargetKeyV2(targetKey) : { kind: 'agent', identity: parseQualifiedPluginContributionKey(key) };
  };
  const addAccounts = (value: unknown) => {
    const bindings = ConnectedServiceBindingsV2IngressSchema.safeParse(value);
    if (bindings.success) connectedServices.push(bindings.data);
  };
  const addSignIns = (target: unknown, model: unknown, connectedServices: unknown,
    presetModel?: SessionModelSelection | null, named?: readonly string[], teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1,
    presetServices?: ConnectedServiceBindingsV2) => {
    const agentTarget = AgentExecutionTargetV1Schema.safeParse(target).data;
    const modelSelection = SessionModelSelectionSchema.safeParse(model).data;
    const ref = readAuthoredSessionModelSelection({ agentTarget, modelSelection, teamCredentialBindings })?.ref
      ?? PersonalSessionModelRefSchema.safeParse(model).data;
    const provider = ref && readSessionModelRefProviderConnectionId(ref);
    const presetProvider = presetModel && readSessionModelRefProviderConnectionId(presetModel.ref);
    if (provider) providerConnectionIds.add(provider);
    if (presetProvider) providerConnectionIds.add(presetProvider);
    if (agentTarget) {
      const modelRef = presetModel === undefined ? ref
        : presetModel && backendTargetKeysMatch(agentTarget, presetModel.ref.agentTargetKey) ? presetModel.ref : undefined;
      const defaultServiceIds = named?.length ? new Set(named) : undefined;
      const useAgentDefault = Boolean(readWorkflowStepDefaultAccountAgentV1({ agentTarget, connectedServices, modelRef }));
      addAgent(agentTarget, !!defaultServiceIds || useAgentDefault, defaultServiceIds);
      poolModelChoices.push({ agentTarget, modelRef, defaultServiceIds,
        useAgentDefault: useAgentDefault && !presetServices,
        connectedServices: connectedServices === null ? null : ConnectedServiceBindingsV2IngressSchema.safeParse(connectedServices).data ?? presetServices });
    }
    addAccounts(connectedServices);
    return agentTarget;
  };
  const needs = { agentTargets, startAgentTargets, stepAgentDefinitionIds, restrictedOwnAgentStarts, permissionDefaultAgentTargetKeys,
    connectedServices, providerConnectionIds, roleIds, defaultServiceIdsByAgentTargetKey, poolModelChoices };

  const addOwnAgentStart = (target: AgentExecutionTargetV1 | undefined, start: WorkflowLaunchSelection) => {
    if (target?.definitionId) restrictedOwnAgentStarts.push({ ...start, definitionId: target.definitionId });
  };
  if ('acceptedStarts' in input) {
    for (const { facts, runsAs } of input.acceptedStarts) {
      const target = addSignIns(facts.agentTarget, facts.modelSelection, facts.connectedServices, undefined, facts.connectedServicesDefaultServiceIds);
      if (runsAs.kind === 'session') addOwnAgentStart(target, readSpawnLaunchFields(facts));
    }
    if (!input.override) return needs;
  }

  const profiles = new Map(input.launchProfiles?.map(profile => [profile.id, projectSessionStartPresetV1(profile)]));
  const roleSelection = (definition?: WorkflowDefinitionV1) => ({
    ...(input.originSelection ? projectWorkflowRunOriginSelectionV1(input.originSelection) : {}),
    ...readRequesterWorkflowRoleSelectionV1(input.roles), workflowRoles: definition?.roles,
    runOverrides: 'request' in input ? input.request.roleOverrides : undefined,
  });
  const addStart = (definition: WorkflowDefinitionV1 | undefined, start: Readonly<{
    agentTarget?: unknown; modelSelection?: unknown; connectedServices?: unknown; profileId?: unknown; roleId?: string;
    teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
    connectedServicesDefaultServiceIds?: readonly string[];
    presetFallback?: Readonly<{ agentTargetKey: string; modelSelection?: SessionModelSelection }>;
  }>, selectedRoleId?: string) => {
    const preset = typeof start.profileId === 'string' ? profiles.get(start.profileId) : undefined;
    const roleId = selectedRoleId ?? start.roleId ?? (preset?.startsAs?.kind === 'role' ? preset.startsAs.roleId : undefined);
    const role = roleId && !selectedRoleId && resolveRoleSelectionV1({ ...roleSelection(definition), roleId });
    if (roleId) roleIds.add(roleId);
    const roleEngine = role && role.ok ? role.selection.engine : undefined;
    const targetKey = roleEngine?.agentTargetKey ?? preset?.preferredAgentTargetKey ?? start.presetFallback?.agentTargetKey;
    const target = !roleEngine && start.agentTarget ? start.agentTarget : targetKey && readTargetKey(targetKey);
    const model = roleEngine ? readRoleEngineSessionModelSelectionV1(roleEngine) : !role || role.ok ? start.modelSelection : undefined;
    const { preferredModelSelection = start.presetFallback?.modelSelection } = preset ?? {};
    // The receiver resolves Preset accounts against the Agent's purposes.
    let presetServices: ConnectedServiceBindingsV2 | undefined;
    if (start.connectedServices === undefined) for (const { purpose, choice } of preset?.connectedAccounts ?? []) {
      if (choice.account !== 'personal') continue;
      const { target } = choice;
      const service = target.kind === 'account' ? target.account.service : target.service;
      const selection = projectAgentConnectedAccountPurposeDefaultsToSessionBindings([{ purpose, service, target, teamResource: null }]);
      if (!selection) continue;
      connectedServices.push(selection);
      presetServices = { v: 2, bindingsByServiceId: { ...presetServices?.bindingsByServiceId, ...selection.bindingsByServiceId } };
    }
    // A Preset can replace or clear a Role's model. Keep the Role's Provider as a candidate.
    return addSignIns(target, model, start.connectedServices, typeof start.profileId === 'string' && roleId
      ? preset?.preferredModelSelection ?? null : model === undefined ? preferredModelSelection : undefined,
      start.connectedServicesDefaultServiceIds, start.teamCredentialBindings, presetServices);
  };

  const addParticipant = (definition: WorkflowDefinitionV1 | undefined, participant: NonNullable<ReturnType<typeof normalizeAuthoredExecutableParticipantSelectionV1>>) => {
    if (participant.kind === 'model') return addStart(definition, participant.launch);
    if (participant.kind === 'agent') return addStart(definition, participant.choice.kind === 'role' ? { roleId: participant.choice.roleId }
      : { profileId: participant.choice.presetId, presetFallback: participant.presetEngineFallback });
  };
  const collect = (definition: WorkflowDefinitionV1 | undefined, choice: WorkflowStartChoice) => {
    if (choice.kind === 'participant') {
      const target = addParticipant(definition, choice.participant);
      addOwnAgentStart(target, readParticipantLaunch(choice.participant) ?? {});
      return;
    }
    try {
      const engine = resolveWorkflowEngineSelectionV1(choice.selection);
      const roleId = engine && 'role' in engine ? engine.role : undefined;
      const authored = { ...choice.selection, purpose: 'authoring' as const };
      const { step, defaults } = choice.selection;
      const sessionTarget = step?.executionTarget ?? defaults.executionTarget;
      const producerExecutionTarget = choice.selection.producerExecutionTarget
        ?? ((step?.conversation ?? defaults.conversation)?.kind === 'from_step' && sessionTarget?.kind === 'session'
          ? sessionTarget : undefined);
      let selected;
      try {
        selected = resolveWorkflowStepSelectionV1({ ...choice.selection, producerExecutionTarget, roleSelection: roleSelection(definition) });
      } catch (error) {
        if (!roleId || !(error instanceof WorkflowStepSelectionErrorV1)) throw error;
        // A missing Role can still leave independent Action starts known.
        selected = resolveWorkflowStepSelectionV1(authored);
      }
      const selectedRoleId = selected.role?.roleId;
      if (choice.kind === 'step') {
        const target = addStart(definition, { ...selected.selection, roleId }, selectedRoleId);
        if (target?.definitionId) stepAgentDefinitionIds.add(target.definitionId);
        const runTarget = 'request' in input ? input.request.executionTarget : input.override?.executionTarget;
        const authoredTarget = choice.selection.step?.executionTarget
          ?? (selected.role ? { kind: selected.role.runsAs.kind === 'session' ? 'session' : 'detached_run' } : undefined)
          ?? runTarget ?? choice.selection.defaults.executionTarget;
        if (authoredTarget?.kind !== 'detached_run') addOwnAgentStart(target, readSpawnLaunchFields(selected.selection));
        return;
      }
      const resolved = resolveWorkflowActionStart(choice, selected.selection);
      for (const request of resolved.ok ? resolved.requests : resolved.knownRequests ?? []) {
        if (request.kind !== 'spawn_new' && request.kind !== 'execution_run') continue;
        if (resolved.ok && request.kind === 'execution_run' && choice.actionId === EXECUTION_RUN_START_ACTION_ID_V1 && !roleId && !request.roleId) {
          const needs = readBackgroundRunSignInNeedsV1(resolved.effectiveInput);
          const agent = readBackgroundRunAgentTargetV1(resolved.effectiveInput);
          if (agent?.target.definitionId) addAgent(agent.target, false);
          needs.agentTargets.forEach((target, key) => addAgent(target, true, needs.defaultServiceIdsByAgentTargetKey?.get(key)));
          needs.providerConnectionIds.forEach(id => providerConnectionIds.add(id));
          connectedServices.push(...needs.connectedServices);
          if (typeof resolved.effectiveInput.presetId === 'string') addStart(definition, request.facts);
          else if (agent) {
            const selection = readRunConnectedServiceSelectionV1(resolved.effectiveInput);
            const { modelSelection, modelId, teamCredentialModel } = resolved.effectiveInput;
            const modelRef = PersonalSessionModelRefSchema.safeParse(modelSelection).data
              ?? (typeof modelId === 'string'
                ? PersonalSessionModelRefSchema.safeParse({ agentTargetKey: agent.key, providerConnectionId: null, modelId }).data
                : undefined);
            if (selection.ok) poolModelChoices.push({ agentTarget: agent.target, connectedServices: selection.bindings,
              defaultServiceIds: needs.defaultServiceIdsByAgentTargetKey?.get(agent.key), useAgentDefault: needs.agentTargets.has(agent.key),
              modelRef, teamCredentialModel: TeamCredentialProviderModelSelectionV1Schema.safeParse(teamCredentialModel).data });
          }
        } else {
          const target = addStart(definition, { ...request.facts, roleId: roleId ?? request.roleId }, selectedRoleId);
          if (request.kind === 'spawn_new') {
            addOwnAgentStart(target, readSpawnLaunchFields({ ...(resolved.ok ? resolved.effectiveInput : undefined), ...request.facts }));
          }
          if (target && request.kind === 'spawn_new' && isSessionSpawnNewActionIdV1(choice.actionId)
            && request.facts.permissionMode === undefined) permissionDefaultAgentTargetKeys.add(buildBackendTargetKeyV2(target));
        }
      }
      if (resolved.ok && isReviewAgentRunActionIdV1(choice.actionId)) {
        for (const reviewer of readEffectiveReviewRoster(resolved.effectiveInput)) {
          const saved = readSavedReviewAgent(reviewer);
          if (saved) addParticipant(definition, saved);
          if (reviewer.kind === 'engine') {
            const parsed = ReviewReviewerSelectionV1Schema.safeParse(reviewer).data;
            if (parsed?.kind !== 'engine') continue;
            const profileId = readReviewEnginePresetIdV1({ launchProfileId: resolved.effectiveInput.launchProfileId }, parsed);
            const target = parsed.runnerAgentTarget ?? readTargetKey(parsed.engineId);
            if (profileId !== undefined && (parsed.launchProfileId !== undefined || target?.kind === 'agent')) {
              addStart(definition, { ...parsed, profileId, agentTarget: target,
                roleId: parsed.roleId ?? (typeof resolved.effectiveInput.roleId === 'string' ? resolved.effectiveInput.roleId : undefined) });
            }
          }
        }
      } else if (!resolved.ok && resolved.knownFacts) addStart(definition, { ...resolved.knownFacts, roleId }, selectedRoleId);
    } catch (error) {
      if (!(error instanceof WorkflowStepSelectionErrorV1)) throw error;
      // A choice that only exists when the step runs keeps the receiver's existing refusal.
    }
  };
  if ('acceptedStarts' in input) {
    if (input.override) collect(undefined, { kind: 'step', selection: input.override.selection });
  } else {
    const root = readWorkflowRunDefinitionChoicesV1(input);
    if (root) visitWorkflowDefinitionStartChoicesV1({ ...root, read: input.readChild ?? root.read }, collect);
  }
  return needs;
}

/** Accounts named by the saved schedule's approved fixed reads. */
export function readArmedWorkflowFixedReadAccountsV1(source: WorkflowDefinitionV1 | undefined,
  actionApprovals: WorkflowTriggerContextV1['actionApprovals'], triggerId: string | undefined) {
  const recipe = source && readSessionWorkSuggestionRecipeV1(source);
  if (!recipe?.sourceActionIds.length || !triggerId) return [];
  const approved = actionApprovals?.find(approval => approval.triggerId === triggerId)?.operation;
  const actions = new Set<string>(recipe.sourceActionIds);
  return approved?.steps.flatMap(step => {
    const account = step.binding === undefined && actions.has(step.actionId) && readWorkflowFixedReadActionAccountRefV1(step);
    return account ? [account] : [];
  }) ?? [];
}

/** A saved start reads the same choices from its retained copy. */
export function readArmedWorkflowSignInNeedsV1({ definition, triggerId, workflowCopy, roles, launchProfiles }: Readonly<{
  definition: Readonly<{ inlineDefinition?: WorkflowDefinitionV1; inputs?: unknown; roleOverrides?: WorkflowSignInRequest['roleOverrides'] }>
    & Pick<WorkflowTriggerContextV1, 'actionApprovals'>;
  triggerId?: string;
  workflowCopy?: ArmedWorkflowCopyV1;
  roles?: RequesterRolesV1;
  launchProfiles?: readonly RestrictedStartLaunchProfileV1[];
}>): WorkflowRunSignInNeeds {
  const source = workflowCopy?.target?.definition ?? definition.inlineDefinition;
  const needs = readWorkflowRunSignInNeedsV1({
    request: { source, inputs: definition.inputs, roleOverrides: definition.roleOverrides },
    savedSources: [], readChild: ref => workflowCopy?.children[ref]?.definition, roles, launchProfiles,
  });
  const fixedReadAccounts = readArmedWorkflowFixedReadAccountsV1(source, definition.actionApprovals, triggerId);
  return fixedReadAccounts.length ? { ...needs, fixedReadAccounts } : needs;
}

type StartContentProbe = Parameters<typeof prepareRestrictedStartContentOmissionsV1>[0][number];

/** Use the same authored start operands as Presets and sign-ins. Unknown Agent choices use the lender's known targets. */
export function readWorkflowStartContentProbesV1(input: Parameters<typeof readWorkflowRunDefinitionChoicesV1>[0] & Readonly<{
  cwd?: string | undefined;
  agentTargets: Iterable<AgentExecutionTargetV1>;
  readChild?: WorkflowDefinitionChoices['read'];
}>): readonly (StartContentProbe & Readonly<{ leafPath?: readonly string[] }>)[] {
  const starts: (StartContentProbe & Readonly<{ leafPath?: readonly string[] }>)[] = [];
  const root = readWorkflowRunDefinitionChoicesV1(input);
  const fallbackTargets = [...input.agentTargets];
  const add = (probe: StartContentProbe, leafPath?: readonly string[]) => {
    if (probe.agentTarget || fallbackTargets.length === 0) starts.push({ ...probe, ...(leafPath ? { leafPath } : {}) });
    else {
      if (leafPath) starts.push({ ...probe, leafPath });
      for (const agentTarget of fallbackTargets) starts.push({ ...probe, agentTarget });
    }
  };
  if (root) visitWorkflowDefinitionStartChoicesV1({ ...root, read: input.readChild ?? root.read }, (definition, choice, leafPath) => {
    const addLeaf = (probe: StartContentProbe) => add(probe, leafPath);
    if (choice.kind === 'participant') {
      const participant = choice.participant;
      if (participant.kind === 'session') return;
      const directory = participant.kind === 'model' ? participant.launch.directory : participant.placement?.directory;
      addLeaf({ agentTarget: participant.kind === 'model' ? participant.launch.agentTarget : undefined,
        cwd: directory?.kind === 'path' ? directory.path : directory === undefined ? input.cwd : null,
        ...(directory !== undefined && directory.kind !== 'path' ? { lateFolder: true } : {}), session: true });
      return;
    }
    try {
      const { selection } = resolveWorkflowStepSelectionV1({ ...choice.selection, purpose: 'authoring' });
      if (choice.kind === 'step') {
        const engine = resolveWorkflowEngineSelectionV1(choice.selection);
        const role = engine && 'role' in engine ? definition.roles?.find(role => role.roleId === engine.role) : undefined;
        addLeaf({ agentTarget: selection.agentTarget ?? undefined, cwd: input.cwd, capabilitySelection: selection.capabilitySelection ?? undefined,
          ...(role?.runsAs?.kind === 'background_run' ? {} : { session: true }) });
        return;
      }
      const fields = projectActionWorkflowSelectionInputV1(choice.actionId, choice.input, selection);
      const shape = SessionSpawnNewMachineActionInputV2Schema.shape;
      if (isSessionSpawnNewActionIdV1(choice.actionId)) {
        const directory = shape.directory.safeParse(fields.directory).data;
        addLeaf({ agentTarget: shape.agentTarget.safeParse(fields.agentTarget).data,
          cwd: directory?.kind === 'path' ? directory.path : fields.directory === undefined ? input.cwd : null,
          ...(fields.directory !== undefined && directory?.kind !== 'path' ? { lateFolder: true } : {}),
          capabilitySelection: shape.capabilitySelection.safeParse(fields.capabilitySelection).data,
          promptStack: shape.promptStack.safeParse(fields.promptStack).data, session: true });
      } else if (isExecutionRunStartActionIdV1(choice.actionId)) {
        const review = readRecord(fields.intentInput);
        const directory = fields.cwd ?? review.cwd;
        addLeaf({ agentTarget: readBackgroundRunAgentTargetV1(fields)?.target ?? undefined,
          cwd: typeof directory === 'string' ? directory : directory === undefined ? input.cwd : null,
          ...(directory !== undefined && typeof directory !== 'string' ? { lateFolder: true } : {}),
          capabilitySelection: shape.capabilitySelection.safeParse(fields.capabilitySelection).data });
      } else {
        addLeaf({ cwd: input.cwd });
      }
    } catch (error) {
      if (!(error instanceof WorkflowStepSelectionErrorV1)) throw error;
      addLeaf({ cwd: input.cwd });
    }
  });
  if (!root) add({ cwd: input.cwd });
  return starts;
}

export function readKeptWorkflowStartContentProbesV1(
  start: Pick<Parameters<ReadKeptWorkflowSignInsV1>[0], 'definition' | 'workflowCopy'>, agentTargets: Iterable<AgentExecutionTargetV1>) {
  const { definition, workflowCopy } = start;
  return readWorkflowStartContentProbesV1({
    request: { source: workflowCopy?.target?.definition ?? definition.inlineDefinition, inputs: definition.inputs },
    savedSources: [], readChild: ref => workflowCopy?.children[ref]?.definition,
    cwd: definition.workspace?.directory, agentTargets,
  });
}
