import type { BackendTargetKeyV2, PersistedBackendTargetRefV2 } from '../../backends/targets/backendTargetRefV2.js';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import type { AiLaunchProfile } from '../../profiles/read.js';
import type { AuthoredAgentParticipantSelectionV1 } from '../../discussions/executableParticipants.js';
import type { ResolvedRoleV1 } from '../../prompts/roles/rolesV1.js';
import { isManagedSessionStartChoiceSourceV1, type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext } from '../../teams/managedDefaults.js';
import { getProfileDefaultBackendTarget } from '../../profiles/profileCompatibility.js';
import { prepareSessionStartV1, projectSessionStartPresetV1, type SessionStartRoutingV1, type SessionStartRowV1 } from './resolveSessionStartV1.js';
import { resolveSessionModelSelectionInputRefV1 } from '../../providers/selection/v1.js';
import { readSessionStartConnectedAccountLayersV1, type SessionSetupConnectedAccountsV1, type SessionStartConnectedServiceFactsV1 } from './sessionStartConnectedServicesV1.js';
import { mergeSessionTeamCredentialBindingIntents } from '../../teams/credentials/sessionBindingIntentV1.js';
import { APPROVAL_INVOLVEMENT_SETTING_ID, ASK_ME_APPROVAL_PROFILE_ID, parseApprovalProfileIdV1 } from '../../actions/approvalProfileIdV1.js';
import type { AgentPermissionIntentV1 } from '../../runtime/permissionIntentV1.js';
import type { SessionModelSelection } from '../../providers/selection/v2.js';
import type { SessionExecutionTargetV1 } from './sessionExecutionTargetV1.js';
import type { SessionDirectoryIntentV1 } from './sessionDirectoryIntentV1.js';
import type { SessionSpawnNewActionAuthoringInputV2 } from './sessionSpawnNewInputV2.js';
import type { WorkStartPreferencesV1 } from '../workStartPreferencesV1.js';
import { needsEnrolledSessionProjectFilesOpenV1 } from './sessionProjectFilesOpenV1.js';
import { readAgentSessionCloudLaunchV1, readRetainedProviderSessionIdV1 } from '../../runtime/agentSessionConfigurationV1.js';

export type SessionStartDocumentsV1 = Readonly<{
  preset?: AiLaunchProfile;
  presetEngineFallback?: AuthoredAgentParticipantSelectionV1['presetEngineFallback'];
  projectCheckout?: ReturnType<typeof import('./resolveSessionStartV1.js').readProjectLocalCheckoutChoiceV1> | null;
  accountCheckout?: ReturnType<typeof import('./resolveSessionStartV1.js').readAccountLocalCheckoutChoiceV1> | null;
  presetSource?: 'project' | 'personal-project';
  row?: SessionStartRowV1;
  role?: ResolvedRoleV1;
  crewId?: string;
  parent?: Readonly<{ agentTarget?: PersistedBackendTargetRefV2; modelSelection?: SessionModelSelection; executionTarget?: SessionExecutionTargetV1; directory?: SessionDirectoryIntentV1; permissionMode?: AgentPermissionIntentV1; approvalProfileTeamOrGroupDerived?: boolean; approvalProfileId?: string | null }>;
}>;
export function readSessionStartSetupConnectedAccountsV1(
  input: Pick<SessionSpawnNewActionAuthoringInputV2, 'connectedServices' | 'connectedServicesAuthIntent' | 'useOwnAccountForPurpose'>,
  documents: SessionStartDocumentsV1 | undefined,
) {
  const profile = documents?.preset;
  return readSessionStartConnectedAccountLayersV1(
    profile && 'connectedAccounts' in profile ? profile.connectedAccounts : undefined,
    documents?.row?.connectedAccounts, input,
  );
}

/**
 * A setup that names its Agent shows "Each person's own account" before anybody chooses, and means it.
 * A setup without an Agent, and a Preset or Role on the Agent of the Session it starts in, take that Session's accounts.
 */
export function leavesSessionStartToOwnAccountsV1(
  input: Parameters<typeof readSessionStartSetupConnectedAccountsV1>[0],
  documents: SessionStartDocumentsV1 | undefined, agentTarget: PersistedBackendTargetRefV2,
): boolean {
  if (input.connectedServices === null || input.connectedServicesAuthIntent && input.connectedServicesAuthIntent.kind !== 'default'
    || readSessionStartSetupConnectedAccountsV1(input, documents) !== undefined) return false;
  const { preset, row, role, parent } = documents ?? {};
  const key = buildBackendTargetKeyV2(agentTarget);
  const setupNames = (target: PersistedBackendTargetRefV2 | null | undefined) => target != null && buildBackendTargetKeyV2(target) === key;
  if (setupNames(row && getProfileDefaultBackendTarget(row))) return true;
  // A Preset or Role on its Session's own Agent keeps that Session's account, which a Team may have given.
  // A Role that names no Agent carries its Session's.
  return !setupNames(parent?.agentTarget)
    && (setupNames(preset && getProfileDefaultBackendTarget(preset)) || role?.engine?.agentTargetKey === key);
}

/** The same start as after a click on "Each person's own account". */
export function withSessionStartOwnAccountsV1(documents: SessionStartDocumentsV1 | undefined,
  connectedAccounts: SessionSetupConnectedAccountsV1): SessionStartDocumentsV1 {
  return { ...documents, row: { ...documents?.row, connectedAccounts } };
}

/** A saved "New worktree" applies to a new Session in a folder on its own Machine, and to nothing that brings its own place along. */
function startsInAutomaticWorktree(input: SessionSpawnNewActionAuthoringInputV2, directory: SessionDirectoryIntentV1 | undefined,
  placement: SessionSpawnNewActionAuthoringInputV2['sessionPlacement']): boolean {
  return directory?.kind === 'path' && (!placement || placement.kind === 'machine'
      && !needsEnrolledSessionProjectFilesOpenV1({ placement, executionTarget: placement.target }))
    && !input.managedCreation && !input.managedTargetPlacement && !input.sourceContext && !input.discussionParticipant
    && readRetainedProviderSessionIdV1(input.configuration?.providerSessionResume) === undefined
    && !readAgentSessionCloudLaunchV1(input.configuration);
}

export type ReadSessionStartRoutingV1 = (target: BackendTargetKeyV2 | string) => SessionStartRoutingV1 | undefined;

/** Exact Session Action projection. The host supplies catalog and managed inventory facts. */
export function prepareSessionSpawnStartV1(input: SessionSpawnNewActionAuthoringInputV2, facts: Readonly<{
  documents?: SessionStartDocumentsV1;
  routingFor: ReadSessionStartRoutingV1;
  managed: ManagedSessionDefaultsContext;
  nearerSettings?: readonly LeveledSettingNearerLayerV1[];
  accountTarget?: SessionStartRoutingV1;
  deferredRouting?: boolean;
  composerSources?: import('./sessionStartProvenanceV1.js').SessionStartComposerSourcesV1;
  setupConnectedServiceFacts?: SessionStartConnectedServiceFactsV1;
}>) {
  const { preset: opened, row, role, crewId, parent } = facts.documents ?? {};
  const routeTarget = (target: PersistedBackendTargetRefV2) => {
    const key = buildBackendTargetKeyV2(target);
    const routing = facts.routingFor(key);
    if (routing || !facts.deferredRouting) return routing;
    // A running Session's metadata can name its Agent in the older backend form; the key reads both.
    const agent = parseBackendTargetKeyV2(key);
    return agent.kind === 'agent' ? { target: agent, key } : undefined;
  };
  const authoredTarget = input.agentTarget && routeTarget(input.agentTarget);
  if (input.agentTarget && !authoredTarget) {
    return { ok: false as const, refusal: { code: 'target_unavailable' as const, reason: 'selection_unavailable' as const } };
  }
  const preset = opened && projectSessionStartPresetV1(opened);
  const fallback = facts.documents?.presetEngineFallback;
  const fallbackTarget = fallback && routeTarget(parseBackendTargetKeyV2(fallback.agentTargetKey));
  if (fallback && !fallbackTarget) {
    return { ok: false as const, refusal: { code: 'target_unavailable' as const, reason: 'selection_unavailable' as const } };
  }
  const fallbackConfiguration = fallback?.configuration;
  const unset = { value: null, updatedAtMs: fallbackConfiguration?.mode.updatedAtMs ?? 0 };
  const place = input.discussionPlacementFallback;
  const prepared = prepareSessionStartV1({
    composer: {
      settings: input.startSettings,
      target: authoredTarget,
      modelSelection: input.modelSelection ?? (input.modelSelectionInput !== undefined
        || input.configuration && (input.configuration.model.value !== null || input.configuration.model.selectionSource === 'explicit')
        || input.teamCredentialBindings?.some(binding => binding.slot.kind === 'provider_model') ? null : undefined),
      configuration: input.configuration,
      permissionMode: input.permissionMode,
      approvalProfileId: input.approvalProfileId,
      capabilitySelection: input.capabilitySelection,
      transcriptStorage: input.transcriptStorage,
      placement: input.sessionPlacement?.kind === 'managed' ? undefined : input.sessionPlacement,
      executionTarget: input.executionTarget,
      directory: input.directory,
      checkout: input.checkoutCreationDraft === undefined ? undefined : input.checkoutCreationDraft ? 'create_worktree' : 'reuse_workspace',
    },
    preset,
    fixCheckout: input.fixCheckout,
    presetSource: facts.documents?.presetSource,
    composerSources: facts.composerSources,
    row,
    role: role && { ok: true, selection: role },
    parent: (parent || fallbackTarget) && {
      target: fallbackTarget ?? (parent?.agentTarget && routeTarget(parent.agentTarget)),
      modelSelection: fallback ? fallback.modelSelection : parent?.modelSelection,
      configuration: fallbackConfiguration && { ...fallbackConfiguration, model: unset, permissionIntent: unset },
      executionTarget: parent?.executionTarget, directory: parent?.directory,
      approvalProfileId: parent?.approvalProfileId, approvalProfileTeamOrGroupDerived: parent?.approvalProfileTeamOrGroupDerived,
      permissionCeiling: parent?.permissionMode,
    },
    managed: facts.managed,
    nearerSettings: facts.nearerSettings,
    account: {
      target: facts.accountTarget,
      ...(place ? { executionTarget: { serverId: place.serverId, machineId: place.machineId }, directory: place.directory } : {}),
    },
    routingFor: facts.routingFor,
    deferredRouting: facts.deferredRouting,
    initialTriggers: input.initialTriggers,
    suppressInheritedAutomations: input.discussionParticipant !== undefined,
    projectContext: input.projectContext,
    secretReferences: input.secretReferenceOverlay,
    connectedServiceOverrides: input,
    setupConnectedAccounts: readSessionStartSetupConnectedAccountsV1(input, facts.documents),
  });
  if (!prepared.ok) return prepared;
  return { ...prepared, complete: (completion: NonNullable<Parameters<typeof prepared.complete>[0]> & {
    admittedInitialWorkStart?: Readonly<{ preferences?: WorkStartPreferencesV1 }>;
  } = {}) => {
    const target = prepared.agentTarget ?? completion.selectedTarget?.target ?? completion.accountTarget?.target;
    const model = input.modelSelectionInput;
    const modelSelectionRef = model && target ? resolveSessionModelSelectionInputRefV1({
      agentTargetKey: buildBackendTargetKeyV2(target), providerConnectionId: model.providerConnectionId ?? null, modelId: model.modelId,
    }) : undefined;
    const { admittedInitialWorkStart } = completion;
    const hasAdmittedInput = admittedInitialWorkStart !== undefined || completion.admittedStartSettingsApplied !== undefined;
    const decision = prepared.complete({ setupConnectedServiceFacts: facts.setupConnectedServiceFacts,
      projectCheckout: facts.documents?.projectCheckout, accountCheckout: facts.documents?.accountCheckout,
      ...completion, readWorkStart: input.initialInput !== undefined && !hasAdmittedInput,
      ...(model && modelSelectionRef !== undefined
      ? { modelSelection: modelSelectionRef ? { v: 1, ref: modelSelectionRef, updatedAt: model.updatedAt } : null }
      : {}) });
    if (!decision.ok) return decision;
    const { fields, connected } = decision;
    const { modelSelectionInput: _modelSelectionInput, useOwnAccountForPurpose: _ownAccount,
      discussionPlacementFallback: _discussionPlacementFallback, fixCheckout, ...authored } = input;
    const makeAutomaticWorktree = input.checkoutCreationDraft === undefined && fields.checkout === 'create_worktree'
      && startsInAutomaticWorktree(input, fields.directory, input.sessionPlacement ?? fields.sessionPlacement);
    if (fixCheckout && fields.checkout === 'create_worktree' && input.checkoutCreationDraft === undefined && !makeAutomaticWorktree) {
      return { ok: false as const, refusal: { code: 'session_checkout_choice_unavailable' as const } };
    }
    const automatic = model && modelSelectionRef === null && fields.modelSelection === null;
    const configuration = automatic ? {
      ...fields.configuration,
      mode: fields.configuration?.mode ?? { value: null, updatedAtMs: model.updatedAt },
      permissionIntent: fields.configuration?.permissionIntent ?? { value: null, updatedAtMs: model.updatedAt },
      options: fields.configuration?.options ?? {},
      model: { value: null, updatedAtMs: model.updatedAt, selectionSource: 'explicit' as const },
    } : fields.configuration;
    const { initialInput } = authored;
    const { workStartPreferencesV1 } = decision.managed;
    const selected: SessionSpawnNewActionAuthoringInputV2 = {
      ...authored,
      ...(initialInput ? { initialInput: { ...initialInput,
        workStartPreferencesV1: hasAdmittedInput
          ? admittedInitialWorkStart ? admittedInitialWorkStart.preferences : initialInput.workStartPreferencesV1
          : workStartPreferencesV1,
      } } : {}),
      agentTarget: fields.agentTarget,
      executionTarget: fields.sessionPlacement?.kind === 'machine' ? fields.sessionPlacement.target : input.executionTarget,
      modelSelection: fields.modelSelection ?? undefined,
      configuration: configuration ?? undefined,
      permissionMode: fields.permissionMode,
      // An inherited profile stays with its source: a Team's may only tighten the member's own approvals.
      approvalProfileId: decision.managed.approvalProfileId.source !== 'parent'
        && (isManagedSessionStartChoiceSourceV1(decision.managed.approvalProfileId.source)
          || fields.approvalProfileId === ASK_ME_APPROVAL_PROFILE_ID && !decision.managed.approvalProfileId.teamOrGroupDerived)
        ? fields.approvalProfileId : undefined,
      // The computer that opens the Session may know a Team profile this one can't, so the level goes with the start.
      ...(fields.approvalInvolvement && (fields.approvalInvolvement !== 'ask' || parseApprovalProfileIdV1(fields.approvalProfileId).askMe)
        ? { startSettings: { ...input.startSettings, [APPROVAL_INVOLVEMENT_SETTING_ID]: fields.approvalInvolvement } } : {}),
      capabilitySelection: fields.capabilitySelection ?? undefined,
      transcriptStorage: fields.transcriptStorage,
      directory: fields.directory,
      ...(makeAutomaticWorktree
        ? { checkoutCreationDraft: { kind: 'git_worktree', displayName: 'session', baseRef: null, branchMode: 'new', automatic: true, ...(fixCheckout ? { required: true } : {}) } as const } : {}),
      sessionPlacement: fields.sessionPlacement ?? input.sessionPlacement,
      ...(crewId ? { crewId } : {}),
      ...(input.keepRunningAsBot && (input.crewId || crewId) ? {
        identity: { ...input.identity, bot: { kind: 'bot' }, createdAsBot: true },
      } : {}),
      initialToolCalls: input.initialToolCalls ?? fields.initialToolCalls,
      ...(fields.initialTriggers !== undefined ? { initialTriggers: fields.initialTriggers } : {}),
      codingPromptBehaviorOverrides: input.codingPromptBehaviorOverrides ?? fields.codingPromptBehaviorOverrides,
      ...(connected.bindings ? { connectedServices: connected.bindings } : {}),
      ...(connected.intents.length ? { teamCredentialBindings: mergeSessionTeamCredentialBindingIntents({
        explicit: input.teamCredentialBindings, admitted: connected.intents,
      }) } : {}),
      ...(role && { roleId: role.roleId }),
    };
    if (selected.approvalProfileId === undefined) delete selected.approvalProfileId;
    return { ...decision, input: selected };
  } };
}

export function projectSessionSpawnStartV1(...args: Parameters<typeof prepareSessionSpawnStartV1>) {
  const prepared = prepareSessionSpawnStartV1(...args);
  return prepared.ok ? prepared.complete() : prepared;
}
