import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { readRetainedProviderSessionIdV1 } from '@happier-dev/protocol/runtime';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { readMachineIsolationPolicyV1, type MachineIsolationPolicyV1, type MachineIsolationV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import { selectMachineIsolationWorkChoiceV1 } from '@happier-dev/protocol/machines/machineIsolationPolicyV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { isHomeAdmittedPresentUserHostInvocation, isPresentUserHostInvocation, isSignedSessionSpawnWithoutRequesterTeam, readInitiatingActionCallerV1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionIdsV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { resolveAgentSpawnPurposeDeclarations } from '@/daemon/connectedServices/requestAuth/agentPurposeDeclarations';
import type { OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { getOrganizationPolicySessionDefaults } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { projectAgentConnectedAccountPurposeDefaultsToSessionBindings } from '@happier-dev/protocol/account/settings/connected-services';
import { sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { ConnectedAccountCatalogSnapshotV1 } from '@happier-dev/protocol/connect/connectedAccountCatalogV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildManagedSessionDefaultsContext, resolveSessionBirthSettingsV1, resolveManagedSessionDefaults, retainSessionBirthSettingHoldV1, type ManagedSessionDefaultsContext, type ManagedConnectedServiceDefaultV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { loadManagedSessionDefaultsContextV1, type ManagedSessionDefaultsContextLoaderV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { tryNormalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { SessionSpawnNewInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { SessionPlacementSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import type { ConnectedServiceBindingsV2, SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol';
import { mergeSessionTeamCredentialBindingIntents, readTeamCredentialProviderModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { ConnectedServicesDefaultUnavailableError, materializeSessionSpawnConnectedServicesDefaults, readAgentPurposeDefaults, readOptionalAgentSpawnPurposeKeys, readTeamModelPurposeCatalogWarning, type ResolveSpawnConnectedServicesTeamResourceCatalog } from '@/session/services/spawnConnectedServicesDefaults';
import { readSessionSpawnConfigurationSource, readSessionSpawnModelChoice, resolveSessionSpawnIsolationWorkKind } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import type { SessionMessageCollectBirthV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { admitAgentAccountSettings, createUnavailableAgentAccountSettingsFailure, type ReadAgentPluginAccountSettings } from './admitAgentAccountSettings';
import { createRequesterSettingsUnavailableFailure } from '@/settings/secrets/savedSecretOperationContext';
import type { LeveledSettingNearerLayerV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { readSessionSpawnMemberDefaults } from './readSessionSpawnMemberDefaults';

type SpawnDefaultSelections = Pick<SessionSpawnNewInputV2,
  'executionTarget' | 'agentTarget' | 'projectContext' | 'approvalProfileId' | 'primaryTeamId' | 'initialAccess' | 'permissionMode' | 'modelSelection' | 'configuration' | 'teamCredentialBindings' | 'identity' | 'attestedContext' | 'isolationOverride' | 'sourceContext' | 'sessionPlacement'>
  & Readonly<{
    connectedServices?: SessionSpawnNewInputV2['connectedServices'] | null;
    connectedServicesDefaultServiceIds?: readonly string[];
  }>;

export type SessionSpawnIsolationDecision = Readonly<{
  policy: MachineIsolationPolicyV1;
  workKind: keyof MachineIsolationPolicyV1['workKinds'];
  choice: MachineIsolationPolicyV1['workKinds']['sessions'];
  configuredSandbox?: MachineIsolationPolicyV1['configuredSandboxes'][string];
}>;

function isolationUnavailable(reason: string, message = 'target_unavailable'): never {
  throw createActionExecuteFailureError({ ok: false, errorCode: 'target_unavailable', error: message,
    details: { reason }, effectAttempted: false,
    // A stored operation and a Workflow step keep the cause, not free details.
    failureCause: { phase: 'session.isolation', errorClass: 'Error', errorCode: reason, httpStatus: null } });
}

/**
 * Work that goes on from an earlier Session keeps its own configuration, and a person who manages this Machine may take it
 * out of the sandbox. For anybody else, and for Agents, Workflows, Automations and plugins, the Machine's policy still
 * decides, or naming earlier work would be the way around it.
 */
export function leavesMachineIsolationPolicy(
  input: Parameters<typeof readSessionSpawnConfigurationSource>[0], context?: ActionExecutorContext,
): boolean {
  if (readSessionSpawnConfigurationSource(input) !== 'retained') return false;
  const binding = context?.externalActionExecutionAuthorization?.binding;
  const caller = readInitiatingActionCallerV1(context?.actionCaller);
  if ((caller && caller.kind !== 'host') || binding?.sessionActionOrigin || binding?.workflowActionOrigin) return false;
  const admission = context?.machineAdmission;
  if (admission) return admission.role === 'manage' || admission.actorAccountId === admission.custodianAccountId;
  return !binding || binding.admittedMachineRole === 'manage' || binding.accountId === binding.custodianAccountId;
}

export function resolveSessionSpawnIsolation(
  input: Pick<SpawnDefaultSelections, 'configuration' | 'sourceContext' | 'sessionPlacement' | 'attestedContext' | 'identity' | 'isolationOverride'>,
  openedMetadata: unknown,
  context?: ActionExecutorContext,
  admittedWorkflowPlacement?: SessionPlacementSelectionV1,
): SessionSpawnIsolationDecision | null {
  const selectedPlacement = admittedWorkflowPlacement ?? input.sessionPlacement;
  // Inside its Project's own computer the Agent is already apart from this Machine.
  const agentStaysHere = selectedPlacement?.kind === 'in_place' && selectedPlacement.agent === 'controller';
  if (selectedPlacement?.kind === 'in_place' && !agentStaysHere) return null;
  let policy: MachineIsolationPolicyV1 | null;
  try { policy = readMachineIsolationPolicyV1(openedMetadata ?? {}); }
  catch { return isolationUnavailable('machine_isolation_policy_unreadable'); }
  if (leavesMachineIsolationPolicy(input, context)) return null;
  const selectedSandbox = selectedPlacement?.kind === 'machine' ? selectedPlacement.configuredSandbox : undefined;
  if (!policy) return selectedSandbox ? isolationUnavailable('machine_isolation_sandbox_unavailable') : null;
  const binding = context?.externalActionExecutionAuthorization?.binding;
  const caller = readInitiatingActionCallerV1(context?.actionCaller);
  const run = admittedWorkflowPlacement !== undefined || caller?.kind === 'workflowRun'
    || caller?.kind === 'automationRun' || Boolean(binding?.workflowActionOrigin);
  // Plugin background ingress (a channel message with no person present) is Bots & channels
  // work, whether or not one verified sender attested it; the host stamps that origin surface.
  const pluginCaller = context?.actionCaller?.kind === 'plugin' ? context.actionCaller : undefined;
  const bot = binding?.actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1
    || (pluginCaller !== undefined && (input.attestedContext !== undefined || pluginCaller.originSurface === 'background'));
  if (!run && !bot && (input.identity?.bot || input.identity?.createdAsBot)) {
    return isolationUnavailable('machine_isolation_bot_origin_unavailable');
  }
  const workKind = resolveSessionSpawnIsolationWorkKind({ workflowRun: run, bot });
  if (input.isolationOverride) {
    const manage = context?.machineAdmission?.role === 'manage' || binding?.admittedMachineRole === 'manage';
    const interactive = context !== undefined
      && (isPresentUserHostInvocation(context) || isHomeAdmittedPresentUserHostInvocation(context, SESSION_SPAWN_NEW_ACTION_ID_V1))
      && context.interactivePresentation !== 'unavailable'
      && context.presentUserApproval?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
      && Boolean(context.presentUserApproval.inputDigest);
    const refusal = !interactive || run || bot ? 'present_user_required' : 'permission_denied';
    if (!manage || !interactive || run || bot) throw createActionExecuteFailureError({ ok: false,
      errorCode: refusal, error: refusal,
      details: { reason: 'machine_isolation_override_requires_interactive_manage' }, effectAttempted: false });
  }
  const selection = selectMachineIsolationWorkChoiceV1(policy, { workKind,
    ...(input.isolationOverride ? { choice: { kind: 'directly' as const } } : selectedSandbox ? {
      choice: { kind: selectedSandbox.kind, configuredSandboxId: selectedSandbox.configuredSandboxId,
        lifecycle: selectedSandbox.lifecycle },
    } : {}),
  });
  if (selection.status === 'unavailable') return isolationUnavailable(selection.reason);
  const { choice, configuredSandbox } = selection;
  // Neither an Agent that works on its Project from here nor a native Session kept on this Machine can move into a sandbox.
  if (agentStaysHere || readRetainedProviderSessionIdV1(input.configuration?.providerSessionResume) !== undefined) {
    return choice.kind === 'sandbox' ? isolationUnavailable('machine_isolation_agent_on_machine_refused', agentStaysHere
      ? 'This computer runs Sessions in a sandbox. Run the Agent in the workspace instead.'
      : 'This computer runs Sessions in a sandbox, and this one ran outside it. Start a new Session on it.') : null;
  }
  if (selectedSandbox && configuredSandbox && (selectedSandbox.presetId !== configuredSandbox.presetId
    || buildQualifiedPluginContributionKey(selectedSandbox.provisioner) !== buildQualifiedPluginContributionKey(configuredSandbox.provisioner))) {
    return isolationUnavailable('machine_isolation_sandbox_unavailable');
  }
  return { policy, workKind, choice, configuredSandbox };
}

function readGovernanceResult(raw: unknown): unknown {
  const failure = ActionExecuteFailureSchema.safeParse(raw);
  if (failure.success) throw createActionExecuteFailureError(failure.data);
  return raw;
}

/** Fill unset launch facets once, using the acting Account's admitted plaintext settings. */
export async function resolveSessionSpawnManagedDefaults(input: SpawnDefaultSelections, params: Readonly<{
  agentId: string;
  sessionSource?: 'local' | 'cloud';
  openedMachineMetadata?: unknown;
  startContext?: ActionExecutorContext;
  admittedInput?: Pick<SessionSpawnNewInputV2, 'approvalProfileId' | 'startSettings'>;
  admittedWorkflowPlacement?: SessionPlacementSelectionV1;
  machineIsolation?: MachineIsolationV1 | null;
  machineIsolationPolicy?: Readonly<Pick<MachineIsolationPolicyV1, 'agentNativeSandboxEnabled'>> | null;
  sandboxTypeSupportsNativeSandbox?: boolean;
  nativeSandboxAvailable?: boolean;
  accountSettings: unknown;
  rawAccountSettings?: Readonly<Record<string, unknown>>;
  purposeCatalog?: ConnectedAccountCatalogSnapshotV1;
  readPurposeCatalog?: () => Promise<ConnectedAccountCatalogSnapshotV1>;
  organizationPolicy: OrganizationPolicyLoadResult;
  capturedContext?: ManagedSessionDefaultsContext;
  nearerSettings?: readonly LeveledSettingNearerLayerV1[];
  readPluginAccountSettings?: ReadAgentPluginAccountSettings;
  requesterSettingsWithheld?: boolean;
  deferAgentAccountSettings?: boolean;
  deferBrokeredPurposeDefaults?: boolean;
  preparedAgentAccountSettings?: NonNullable<ActionExecutorContext['sessionCreationDefaults']>['agentAccountSettingsByAgentTargetKey'];
  preparedQuietReport?: NonNullable<ActionExecutorContext['sessionCreationDefaults']>['quietReport'];
  preparedSessionMessageCollect?: NonNullable<ActionExecutorContext['sessionCreationDefaults']>['sessionMessageCollect'];
  preparedStartSettingsApplied?: NonNullable<ActionExecutorContext['sessionCreationDefaults']>['startSettingsApplied'];
  unavailableDefaults?: NonNullable<ActionExecutorContext['sessionCreationDefaults']>['unavailableDefaults'];
  authoredChoices?: NonNullable<ActionExecutorContext['sessionCreationDefaults']>['authoredChoices'];
  readTeam?: (teamId: string) => Promise<unknown>;
  readHome?: () => Promise<unknown>;
  readWorkspaceRefs?: ManagedSessionDefaultsContextLoaderV1['readWorkspaceRefs'];
  readPersonalDefaults?: ManagedSessionDefaultsContextLoaderV1['readPersonalDefaults'];
  readSource?: ManagedSessionDefaultsContextLoaderV1['readSource'];
  resolveTeamCredentialResourceCatalog?: ResolveSpawnConnectedServicesTeamResourceCatalog;
  signal?: AbortSignal;
}>) {
  const targetKey = buildBackendTargetKeyV2(input.agentTarget);
  const explicitModel = readSessionSpawnModelChoice(input, input.agentTarget);
  const policy = getOrganizationPolicySessionDefaults(params.organizationPolicy);
  // A locked model remains in the managed admission path, independently of
  // a Team model the requester authored but the organization may override.
  const hasLockedModel = policy?.locked === true && policy.values.modelByAgentTargetKey?.[targetKey] !== undefined;
  const teamCredentialModel = hasLockedModel ? null
    : readTeamCredentialProviderModelSelection({ modelSelection: explicitModel });
  const declarations = readAgentPurposeDefaults({ agentId: params.agentId, sessionSource: params.sessionSource });
  const indexedDeclarations = declarations.map((entry) => ({
    entry,
    purposeKey: qualifiedPurposeKey(entry.purpose),
    serviceKey: buildQualifiedPluginContributionKey(entry.service),
  }));
  let teamBindingPurposeKeys: Set<string> | undefined;
  if (input.teamCredentialBindings && input.teamCredentialBindings.length > 0) {
    teamBindingPurposeKeys = new Set<string>();
    for (let i = 0; i < input.teamCredentialBindings.length; i += 1) {
      const intent = input.teamCredentialBindings[i]!;
      if (intent.slot.kind === 'connected_service_purpose') {
        teamBindingPurposeKeys.add(qualifiedPurposeKey(intent.slot.purpose));
      }
    }
  }
  const explicitPurposes: ManagedConnectedServiceDefaultV1[] = [];
  const explicitPurposeKeys = new Set<string>();
  for (let i = 0; i < indexedDeclarations.length; i += 1) {
    const { entry, purposeKey, serviceKey } = indexedDeclarations[i]!;
    if (input.connectedServices === null) {
      explicitPurposes.push({ ...entry, target: null, teamResource: null });
      explicitPurposeKeys.add(purposeKey);
      continue;
    }
    const binding = input.connectedServices?.bindingsByServiceId[serviceKey];
    const hasSlot = teamBindingPurposeKeys?.has(purposeKey) === true;
    if (!binding && !hasSlot) continue;
    const target = binding?.source === 'connected'
      ? binding.selection === 'group'
        ? { kind: 'group' as const, service: entry.service, groupId: binding.groupId }
        : { kind: 'account' as const, account: { service: entry.service, accountId: binding.profileId } }
      : null;
    // Session Team bindings omit teamId; retain the authored selection below
    // only when the canonical decision actually selected explicit intent.
    explicitPurposes.push({ purpose: entry.purpose, service: entry.service, target, teamResource: null });
    explicitPurposeKeys.add(purposeKey);
  }
  const namedDefaultServices = new Set(input.connectedServicesDefaultServiceIds);
  if (explicitPurposes.length > 0 || teamCredentialModel || namedDefaultServices.size > 0) {
    // A Run naming defaults chooses which saved sign-ins participate.
    // An exact Team model settles the optional Agent authentication purposes.
    // An explicit authentication choice retains required defaults and distinct Cloud credentials.
    // Submit both through managed precedence so purpose locks still apply.
    const optionalAgentPurposes = teamCredentialModel
      ? readOptionalAgentSpawnPurposeKeys({ agentId: params.agentId, sessionSource: params.sessionSource })
      : undefined;
    const defaultedAgentPurposes = teamCredentialModel ? undefined : new Set(resolveAgentSpawnPurposeDeclarations({
      agentId: params.agentId, contributions: readCurrentContributionRegistry(), sessionSource: params.sessionSource ?? 'local',
    })?.declarations.filter(entry => entry.required || entry.sessionSource === 'cloud').map(entry => entry.purpose));
    for (let i = 0; i < indexedDeclarations.length; i += 1) {
      const { entry, purposeKey, serviceKey } = indexedDeclarations[i]!;
      const allowDefaults = namedDefaultServices.size > 0 ? namedDefaultServices.has(serviceKey)
        : optionalAgentPurposes ? !optionalAgentPurposes.has(purposeKey)
          : defaultedAgentPurposes?.has(entry.purpose.purpose);
      if (explicitPurposeKeys.has(purposeKey) || allowDefaults) continue;
      explicitPurposes.push({ ...entry, target: null, teamResource: null });
      explicitPurposeKeys.add(purposeKey);
    }
  }
  const sharedTeamIds = new Set(input.initialAccess?.grants.flatMap(({ subject }) => subject.kind === 'account' ? [] : [subject.teamId]));
  // Explicit choices (including the native disposition for other optional
  // sources) outrank saved member values. A policy lock also settles its
  // purpose without consulting the member catalog.
  const settledPurposes = new Set<string>(explicitPurposeKeys);
  if (policy?.locked) {
    const lockedEntries = policy.values.connectedServicesByAgentTargetKey?.[targetKey];
    if (lockedEntries) {
      for (let i = 0; i < lockedEntries.length; i += 1) {
        settledPurposes.add(qualifiedPurposeKey(lockedEntries[i]!.purpose));
      }
    }
  }
  const needsPurposeCatalog = params.purposeCatalog?.status !== 'ready'
    && indexedDeclarations.some(({ purposeKey }) => !settledPurposes.has(purposeKey))
    && Boolean(params.readPurposeCatalog);
  const needsCapturedDefaults = !params.capturedContext && readSessionSpawnConfigurationSource(input) !== 'retained';
  const workflowProject = input.projectContext === undefined ? params.startContext?.workflowSessionProjectWorkspace : undefined;
  const [purposeCatalogResult, capturedResult] = await Promise.allSettled([
    needsPurposeCatalog ? params.readPurposeCatalog!() : Promise.resolve(params.purposeCatalog),
    needsCapturedDefaults
      ? loadManagedSessionDefaultsContextV1({ ...input.projectContext,
          ...(workflowProject ? { workspace: { ...workflowProject,
            serverId: params.startContext?.serverIdentityId ?? input.executionTarget.serverId } } : {}),
          primaryTeamId: input.primaryTeamId, sharedTeamIds: [...sharedTeamIds], policyDefaults: policy,
        }, {
          ...(params.readWorkspaceRefs ? { readWorkspaceRefs: params.readWorkspaceRefs } : {}),
          ...(params.readPersonalDefaults ? { readPersonalDefaults: params.readPersonalDefaults } : {}),
          readSource: source => params.readSource!(source),
          ...(params.readTeam ? { readTeam: async (teamId: string) => {
            const raw = await params.readTeam!(teamId);
            const failure = ActionExecuteFailureSchema.safeParse(raw);
            return failure.success ? failure.data : answerReader(TeamSummaryV1Schema).parse(raw);
          } } : {}),
          ...(params.readHome ? { readHome: async () => HomeSessionDefaultsProjectionV1Schema.parse(readGovernanceResult(await params.readHome!())) } : {}),
        })
      : Promise.resolve({
          context: params.capturedContext ?? buildManagedSessionDefaultsContext({}),
          unavailableDefaults: params.unavailableDefaults,
        }),
  ]);
  const connectedServicesDefaultWarning = purposeCatalogResult.status === 'rejected'
    ? readTeamModelPurposeCatalogWarning(purposeCatalogResult.reason, teamCredentialModel, params.signal)
    : undefined;
  if (purposeCatalogResult.status === 'rejected' && !connectedServicesDefaultWarning) throw purposeCatalogResult.reason;
  if (capturedResult.status === 'rejected') throw capturedResult.reason;
  const purposeCatalog = purposeCatalogResult.status === 'fulfilled' ? purposeCatalogResult.value : undefined;
  const captured = capturedResult.value;
  const accountSettings = params.accountSettings;
  const settings = accountSettings && typeof accountSettings === 'object' && !Array.isArray(accountSettings)
    ? accountSettings as Readonly<Record<string, unknown>> : {};
  // Without readable Settings the member defaults captured by the requester's own client stand.
  const localMemberDefaults = accountSettings === null ? undefined : readSessionSpawnMemberDefaults(input.agentTarget, {
    agentId: params.agentId, accountSettings: settings, rawAccountSettings: params.rawAccountSettings,
    purposeCatalog, sessionSource: params.sessionSource,
  });
  const memberDefaults = localMemberDefaults && params.rawAccountSettings === undefined
    ? { ...localMemberDefaults, settings: captured.context.memberDefaults?.settings }
    : localMemberDefaults;
  const creationMachineApprovalProfileId = tryNormalizeActionsSettingsV1(settings.actionsSettingsV1)
    ?.machineApprovalProfiles?.[input.executionTarget.machineId];
  const capturedContext = connectedServicesDefaultWarning && captured.context.memberDefaults
    ? { ...captured.context, memberDefaults: {
        ...captured.context.memberDefaults, connectedServicesByAgentTargetKey: undefined,
      } }
    : captured.context;
  const completedContext = buildManagedSessionDefaultsContext({ context: capturedContext, memberDefaults, policy,
    creationMachineApprovalProfileId });
  const explicitPermission = input.permissionMode ?? input.configuration?.permissionIntent.value ?? undefined;
  const authoredPlacement = params.authoredChoices?.sessionPlacement
    ?? (params.authoredChoices ? undefined : input.sessionPlacement);
  const explicitPlacement = authoredPlacement && authoredPlacement.kind !== 'managed' ? authoredPlacement
    : !params.authoredChoices || params.authoredChoices.executionTarget
      ? { kind: 'machine' as const, target: params.authoredChoices?.executionTarget ?? input.executionTarget }
      : undefined;
  const authoredSettings = params.admittedInput?.startSettings;
  const resolved = resolveManagedSessionDefaults({
    ...completedContext,
    machineIsolation: params.machineIsolation,
    machineIsolationPolicy: params.machineIsolationPolicy,
    sandboxTypeSupportsNativeSandbox: params.sandboxTypeSupportsNativeSandbox,
    nativeSandboxAvailable: params.nativeSandboxAvailable,
    explicitAgentSandbox: input.configuration?.nativeSandbox,
    retainedNativeProfile: readRetainedProviderSessionIdV1(input.configuration?.providerSessionResume) !== undefined,
    agentTargetKey: targetKey,
    explicitChoices: {
      defaultAgentTarget: params.authoredChoices ? params.authoredChoices.agentTarget : input.agentTarget,
      ...(authoredSettings === undefined ? {} : { settings: authoredSettings }),
      ...(input.approvalProfileId === undefined ? {} : { approvalProfileId: input.approvalProfileId }),
      ...(explicitPlacement ? { placement: explicitPlacement } : {}),
      ...(explicitPermission ? { permissionModeByAgentTargetKey: { [targetKey]: explicitPermission } } : {}),
      ...(explicitModel !== undefined ? { modelByAgentTargetKey: { [targetKey]: explicitModel } } : {}),
      connectedServicesByAgentTargetKey: { [targetKey]: explicitPurposes },
    },
  });
  const decisions = new Map(resolved.connectedServices.flatMap(decision => decision.value
    ? [[qualifiedPurposeKey(decision.value.purpose), decision] as const] : []));
  const teamDefaultsUnscoped = params.startContext !== undefined && isSignedSessionSpawnWithoutRequesterTeam(params.startContext);
  const signedRequester = params.startContext?.externalActionExecutionAuthorization?.binding;
  const onRequesterMachine = signedRequester && signedRequester.accountId === signedRequester.custodianAccountId;
  // Managed purposes cannot introduce an undeclared consumer or service.
  const deferredPurposes: ManagedConnectedServiceDefaultV1[] = [];
  const selectedPurposes: ManagedConnectedServiceDefaultV1[] = [];
  for (let i = 0; i < indexedDeclarations.length; i += 1) {
    const decision = decisions.get(indexedDeclarations[i]!.purposeKey);
    if (!decision?.value) continue;
    if (teamDefaultsUnscoped && decision.value.teamResource) {
      // The requester’s Machine opens its exact saved share during launch admission.
      if (onRequesterMachine && decision.source === 'member') {
        deferredPurposes.push(decision.value);
      } else if (decision.source === 'member' || decision.lock) {
        throw new ConnectedServicesDefaultUnavailableError('connected_services_team_default_requires_current_resource');
      }
      continue;
    }
    if (params.deferBrokeredPurposeDefaults && decision.value.teamResource?.selection.deliveryMode === 'brokered') {
      deferredPurposes.push(decision.value);
      continue;
    }
    selectedPurposes.push(decision.value);
  }
  const payload = selectedPurposes.length > 0 ? await materializeSessionSpawnConnectedServicesDefaults({
    agentId: params.agentId, purposeDefaults: selectedPurposes,
    ...(params.resolveTeamCredentialResourceCatalog ? { resolveTeamCredentialResourceCatalog: params.resolveTeamCredentialResourceCatalog } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  }) : null;
  const bindingsByServiceId: ConnectedServiceBindingsV2['bindingsByServiceId'] = {
    ...input.connectedServices?.bindingsByServiceId,
    ...(payload?.connectedServices ?? projectAgentConnectedAccountPurposeDefaultsToSessionBindings(selectedPurposes))?.bindingsByServiceId,
    ...projectAgentConnectedAccountPurposeDefaultsToSessionBindings(deferredPurposes)?.bindingsByServiceId,
  };
  for (let i = 0; i < indexedDeclarations.length; i += 1) {
    const { purposeKey, serviceKey } = indexedDeclarations[i]!;
    const decision = decisions.get(purposeKey);
    const explicit = input.connectedServices?.bindingsByServiceId[serviceKey];
    if (decision?.source !== 'explicit') continue;
    if (explicit) bindingsByServiceId[serviceKey] = explicit;
    else delete bindingsByServiceId[serviceKey];
  }
  const selectedModel = resolved.model.value;
  const modelBinding = selectedModel?.v === 2 && selectedModel.ref.source === 'team_resource'
    ? sessionModelSelectionV2TeamBindingIntent(selectedModel) : undefined;
  const explicitTeamBindings = input.teamCredentialBindings?.filter(intent => intent.slot.kind === 'provider_model'
    ? !resolved.model.lock
    : !decisions.get(qualifiedPurposeKey(intent.slot.purpose))?.lock);
  const admittedTeamBindings: SessionTeamCredentialBindingIntentListV1 = [
    ...(payload?.teamCredentialBindings ?? []), ...(modelBinding ? [modelBinding] : []),
  ];
  const teamCredentialBindings = mergeSessionTeamCredentialBindingIntents({ explicit: explicitTeamBindings, admitted: admittedTeamBindings });
  const approvalProfile = resolved.approvalProfileId;
  const inheritedTeamOrGroupProfile = params.admittedInput !== undefined
    && params.admittedInput.approvalProfileId === undefined
    && params.startContext?.approvalProfileTeamOrGroupDerived === true
    && approvalProfile.source === 'explicit'
    && typeof approvalProfile.value === 'string'
    && parseApprovalProfileIdV1(approvalProfile.value).profileId === parseApprovalProfileIdV1(params.startContext.approvalProfileId).profileId;
  const birthSettings = resolveSessionBirthSettingsV1({
    ...completedContext,
    ...(authoredSettings ? { nearer: [{ source: 'request', settings: authoredSettings }] } : {}),
  }, {
    quietReport: params.preparedQuietReport,
    sessionMessageCollect: params.preparedSessionMessageCollect,
  }, { record: { admitted: params.preparedStartSettingsApplied }, receiverPolicy: policy });
  const unavailableDefaults = retainSessionBirthSettingHoldV1(
    captured.unavailableDefaults, birthSettings.quietReport, birthSettings.sessionMessageCollect,
  );
  const selectedAgent = input.agentTarget.kind === 'agent' ? input.agentTarget.identity : undefined;
  const prepared = params.preparedAgentAccountSettings;
  const selectedKey = selectedAgent && buildQualifiedPluginContributionKey(selectedAgent);
  const entry = selectedKey ? prepared?.[selectedKey] : undefined;
  const admitted = entry && buildQualifiedPluginContributionKey(entry.agent) === selectedKey ? entry : undefined;
  const prepareAgentAccountSettings = selectedAgent && (admitted || readSessionSpawnConfigurationSource(input) !== 'retained')
    ? (nearer: typeof params.nearerSettings = params.nearerSettings) => {
        if (admitted) return Promise.resolve(admitted);
        if (prepared) {
          return admitAgentAccountSettings({ agent: selectedAgent, context: {},
            admissionFailure: createRequesterSettingsUnavailableFailure('requester_account_settings') });
        }
        return admitAgentAccountSettings({
          agent: selectedAgent, nearer, readPluginAccountSettings: params.readPluginAccountSettings,
          context: params.requesterSettingsWithheld ? { ...completedContext, readFailures: {
            ...completedContext.readFailures, member: ActionExecuteFailureSchema.parse(createUnavailableAgentAccountSettingsFailure(true)),
          } } : completedContext,
        });
      }
    : undefined;
  const agentAccountSettings = params.deferAgentAccountSettings ? undefined : await prepareAgentAccountSettings?.();
  return {
    ...(agentAccountSettings ? { agentAccountSettings } : {}),
    ...(params.deferAgentAccountSettings && prepareAgentAccountSettings ? { prepareAgentAccountSettings } : {}),
    resolveIsolation: () => resolveSessionSpawnIsolation(input, params.openedMachineMetadata, params.startContext, params.admittedWorkflowPlacement),
    placement: resolved.placement,
    ...birthSettings,
    leveledSettingsContext: completedContext,
    ...(connectedServicesDefaultWarning ? { connectedServicesDefaultWarning } : {}),
    ...(unavailableDefaults ? { unavailableDefaults } : {}),
    primaryTeamId: capturedContext.primaryTeamId,
    approvalProfileId: approvalProfile.value ?? null,
    approvalProfileTeamOrGroupDerived: approvalProfile.teamOrGroupDerived || inheritedTeamOrGroupProfile,
    nativeSandbox: resolved.agentSandbox.value,
    agentSandbox: resolved.agentSandbox,
    permissionMode: resolved.permissionMode.value,
    resolvedModelSelection: selectedModel,
    modelSelection: selectedModel ?? input.modelSelection,
    connectedServices: { v: 2 as const, bindingsByServiceId },
    selectedPurposes: [...selectedPurposes, ...deferredPurposes],
    ...(teamCredentialBindings ? { teamCredentialBindings } : {}),
    ...(payload ? { connectedServicesUpdatedAt: payload.connectedServicesUpdatedAt } : {}),
  };
}
