import { areServerProfileIdentifiersEquivalent } from '../features/payload/capabilities/serverIdentityCapabilities.js';
import type { ActionHomeEquivalence } from '../actions/executor/coreInvocation.js';
import type { ActionExecutorDeps, ActionExecutorContext } from '../actions/executor/types.js';
import { resolveReviewEngineInventoryTarget, reviewActionEngineInventoryInput } from '../actions/executor/reviewEngineInventoryTarget.js';
import { projectActionFailureCauseV1 } from '../actions/actionExecutionResult.js';
import { readAccountChangeRefusalV1 } from '../actions/actionRequestAttributionV1.js';
import { readApiTokenGrantDenialMessageV1 } from '../auth/apiTokenGrantDenialReasonV1.js';
import { isPresentUserHostInvocation } from '../actions/invocationAuthority.js';
import type { ActionExecuteFailure, ActionExecuteResult } from '../actions/actionExecutionResult.js';
import { actionInputIssueFailure } from '../actions/executor/actionInputValidation.js';
import { normalizeActionExecutorThrownError } from '../actions/executor/normalizeActionExecutorThrownError.js';
import { isSessionSpawnNewActionIdV1, REVIEW_IMPORT_ACTION_ID_V1, type ActionId } from '../actions/actionIds.js';
import type { PublicActionResultById } from '../actions/actionSpecs.js';
import { AgentInventoryProbeInputSchema, findActionSpec } from '../actions/actionSpecs.js';
import { projectAgentModelInventoryLimit } from '../actions/specs/agentCatalog.js';
import { AgentModelsProbeObservationSchema } from '../capabilities/agentProbeObservation.js';
import { AgentModelSearchRankSchema } from '../models/descriptor.js';
import { parseWorkflowDefinitionRefV1, formatWorkflowDefinitionRefV1 } from '../workflows/workflowDefinitionRefV1.js';
import { isWorkflowSavedDefinitionActionId } from '../actions/workflowSavedDefinitionActionIds.js';
import { DaemonProviderModelProjectionResponseV1Schema, getConnectedAccountModelObservationConfidence, isProviderSourceModelCatalogConfidenceUsable } from '../rpc/providers.js';
import { resolveTeamCredentialModelOptionsV1 } from './teamCredentialModelOptions.js';
import { AgentExecutionTargetV1Schema } from '../agents/executionTargetV1.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { SessionDirectoryIntentV1Schema } from '../sessions/creation/sessionDirectoryIntentV1.js';
import { buildCloudAgentInventoryDescriptorV1 } from '../sessions/metadata/runtimeDescriptorV1.js';
import { isAgentStartReadinessBlockingV1, listAgentBackendsWithReadinessV1 } from '../actions/executor/agents/agentBackendReadiness.js';
import { AgentSessionProviderEnvironmentV1Schema, AgentSessionProviderResumeV1Schema,
  readAgentSessionCloudLaunchV1 } from '../runtime/agentSessionConfigurationV1.js';
import { readCapabilitySelectionCarrierV1, SessionCapabilitySelectionAuthoringV1Schema, setSessionCapabilitySelectionItemV1 } from '../reach/sessionCapabilitySelectionV1.js';
import { SpawnCapabilitiesPreviewOutputV1Schema } from '../actions/specs/sessionCapabilities.js';
import { resolveReviewNarratorPolicy, ReviewEngineCapabilitiesSchema, ReviewEngineListItemSchema,
  SAVED_REVIEW_DECODER_INVENTORY_OPTIONS } from '../reviews/reviewEngines.js';
import { ExecutionRunRetentionPolicySchema } from '../execution/runs/runPrimitives.js';
import { PluginSourceCustodyV1Schema } from '../plugins/runtime/sourceCustody.js';
import { resolveActionBackendTargetSelection, tryNormalizeExecutionBackendOptionValue } from '../actions/resolveActionBackendTargetSelection.js';
import { isDeferredApprovalResult } from '../actions/executor/resultProjection.js';
import { readRecord, readRecordListProperty, readNonEmptyString, isRecord, hasOwn } from './inputRecords.js';
import { ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1, projectArtifactFolderChoicesV1 } from '../prompts/library/artifactFolderOptionsV1.js';
import { ArtifactFolderListResultV1Schema } from '../prompts/library/promptFolderActionSchemasV1.js';
import { ArtifactActionOutputSchemasV1, projectAnalyticsViewOptionsV1 } from '../artifacts/artifactActionsV1.js';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '../artifacts/artifactKindV1.js';
import { projectInputOptionsDependencies } from './inputOptionsDependencies.js';
import { EXECUTION_BACKENDS_ENABLED_OPTIONS_SOURCE_ID, EXECUTION_RUN_ID_INPUT_OPTIONS_SOURCE_ID, inputTypeOptionsSourceId, parseInputTypeOptionsSourceId, REVIEW_REPOSITORY_TRANSCRIPT_ENGINES_OPTIONS_SOURCE_ID_V1, SESSION_ID_INPUT_OPTIONS_SOURCE_ID, UNTITLED_SESSION_OPTION_LABEL } from './inputTypes.js';
import { resolveInputTypeOptions, narrowInputFieldOptions, type InputTypeOptionsQueryV1 } from './inputTypeRuntime.js';
import type { InputOption, InputFieldHint, InputOptionsEmptyAction } from './inputFields.js';
import type { InputOptionsConsumerV1 } from './inputOptionsConsumer.js';
import { DEPLOYMENT_TARGET_MACHINES_OPTIONS_SOURCE_ID_V1, DeploymentTargetLinkMachineV1Schema } from '../deployments/deploymentEnvironmentCreateV1.js';
import { VoiceTrackedSessionAddressV1Schema } from '../sessions/follow/voiceTrackedSessionAddressV1.js';
import { parseSessionAwarenessListResultV1 } from '../sessions/awareness/action.js';
import { SESSION_LIST_PAGE_MAX_LIMIT } from '../sessions/listing/query.js';
import { isSessionAwarenessContentReadableV1 } from '../sessions/awareness/availability.js';
import { readSessionAwarenessWorkStatusV1, readSessionWorkStateGroupV1 } from '../sessions/awareness/presentationV1.js';
import { SessionAwarenessProjectionV1Schema, type SessionAwarenessProjectionV1 } from '../sessions/awareness/projectionV1.js';
import { projectNativeJsonValueForTransport, type JsonValue } from '../json/strictJsonValue.js';
import { MachineTargetV1Schema } from '../machines/machineAccessV1.js';
import { WorkspaceRefV1Schema } from '../workspaces/workspaceRefV1.js';
import { createProjectAnchorOfKeyV1, readWorkspacePathSpellingV1, resolveWorkspacePathBasenameV1 } from '../workspaces/workspaceRefResolutionV1.js';
import { MachineVitalsSnapshotV1Schema } from '../machines/vitals/machineVitalsRpcV1.js';
import { SESSION_CONNECTED_SERVICE_AUTH_OPTIONS_SOURCE_ID, SessionConnectedServiceAuthSwitchOptionsResultSchema } from '../connect/sessionConnectedServiceAuthSwitch.js';
import { SESSION_CONFIG_OPTION_IDS_SOURCE_ID, SESSION_CONFIG_OPTION_VALUES_SOURCE_ID, SessionConfigOptionChoicesSchema } from '../sessions/control/sessionConfigOptionV1.js';
import { resolveExecutionRunScope, resolveSessionControlTarget } from '../actions/executor/sessionScope.js';
import type { DaemonExecutionRunEntry } from '../daemon/executionRuns.js';
import type { ExecutionRunOptionDetailV1 } from './executionRunOptionDetailsV1.js';
import { buildUsageScopeInventoryQuery, readUsageGroupByOptions, readUsagePeriodOptions } from './usageQuery.js';
import { DEPLOYMENT_TELEMETRY_ENVIRONMENTS_OPTIONS_SOURCE_ID_V1, DEPLOYMENT_TELEMETRY_ROUTES_OPTIONS_SOURCE_ID_V1,
  readDeploymentTelemetryCollectorV1, resolveDeploymentTelemetryEnvironmentOptionsV1, resolveDeploymentTelemetryRouteOptionsV1 } from './deploymentTelemetryEnvironmentOptions.js';
import { readUsageScopeOptions, type UsageProjectOptionFacts } from '../usage/usageFilterOptions.js';
import { readUsageAppCallsEnvironmentIds } from '../usage/usageVocabularyV1.js';
import { isMachineRpcTimeoutError, readRpcErrorCode } from '../rpc/errors.js';
import { SAVED_ENVIRONMENT_KEY_FLOW_SCOPE_V1, SAVED_HEALTH_CHECKS_OPTIONS_SOURCE_ID_V1, resolveSavedHealthCheckOptionsV1 } from './savedHealthCheckOptions.js';
import { resolveMachineSetupSoftwareOptions } from './machineSetupSoftwareOptions.js';
import { DesktopDisplaysListResultSchema } from '../actions/specs/desktopShell.js';
import { BrowserExtensionsListResultV1Schema } from '../actions/browserExtensionActions.js';

function readSpawnDraftCloudModelDescriptor(input: Record<string, unknown>) {
  const configuration = readRecord(input.configuration);
  const selection = readAgentSessionCloudLaunchV1({
    providerEnvironment: AgentSessionProviderEnvironmentV1Schema.safeParse(configuration.providerEnvironment).data,
    providerSessionResume: AgentSessionProviderResumeV1Schema.safeParse(configuration.providerSessionResume).data,
  });
  if (!selection) return undefined;
  const target = AgentExecutionTargetV1Schema.safeParse(input.agentTarget);
  return target.success ? buildCloudAgentInventoryDescriptorV1(target.data.identity) : undefined;
}

export function normalizeResolvedOptions(
  value: unknown,
  options: Readonly<{ allowEmptyValue?: boolean; includeModelRank?: boolean }> = {},
): readonly Readonly<{ value: string; label: string; description?: string; disabled?: boolean; searchRank?: number }>[] {
  const items = readRecordListProperty(value, 'items').length > 0
    ? readRecordListProperty(value, 'items')
    : Array.isArray(value)
      ? value.filter(isRecord)
      : [];

  return items
    .map((item) => {
      const valueCandidate =
        typeof item?.targetKey === 'string'
          ? item.targetKey
          : typeof item?.value === 'string'
          ? item.value
          : typeof item?.id === 'string'
            ? item.id
            // Machine inventory rows (the UI machines list) name their Machine by machineId.
            : typeof item?.machineId === 'string'
            ? item.machineId
            : typeof item?.modelId === 'string'
              ? item.modelId
              : typeof item?.path === 'string'
                ? item.path
                : typeof item?.agentId === 'string'
                  ? item.agentId
                  : typeof item?.engineId === 'string'
                    ? item.engineId
                    : null;
      if (valueCandidate === null || (valueCandidate === '' && options.allowEmptyValue !== true)) return null;
      const labelCandidate =
        typeof item?.label === 'string'
          ? item.label
          : typeof item?.title === 'string'
            ? item.title
            : valueCandidate;
      const descriptionCandidate = typeof item?.description === 'string' ? item.description : undefined;
      const disabledCandidate =
        item?.disabled === true || item?.enabled === false ? true : undefined;
      const rank = options.includeModelRank ? AgentModelSearchRankSchema.safeParse(item.searchRank) : undefined;
      return {
        value: valueCandidate,
        label: labelCandidate,
        ...(descriptionCandidate ? { description: descriptionCandidate } : {}),
        ...(disabledCandidate ? { disabled: true as const } : {}),
        ...(rank?.success && rank.data !== undefined ? { searchRank: rank.data } : {}),
      };
    })
    .filter((option): option is NonNullable<typeof option> => option !== null);
}

/**
 * A Machine picker's choices from a Machine inventory read: retired and replaced Machines are not
 * choices, each says whether it can answer now, and the online ones lead in their listed order.
 * `toChoice` names one Machine (`null` skips it; `'invalid'` refuses the whole read).
 */
function readMachineChoices(
  result: unknown,
  toChoice: (machine: Record<string, unknown>) => Omit<InputOption, 'description'> | null | 'invalid',
): InputOption[] | null {
  const online: InputOption[] = [];
  const offline: InputOption[] = [];
  for (const machine of readCurrentMachines(result)) {
    const choice = toChoice(machine);
    if (choice === 'invalid') return null;
    if (!choice) continue;
    const answers = isMachineAnswering(machine);
    (answers ? online : offline).push({ ...choice, description: answers ? 'Online' : 'Offline' });
  }
  return [...online, ...offline];
}

/** A Machine inventory read's current Machines: retired and replaced ones are gone. */
function readCurrentMachines(result: unknown): readonly Readonly<Record<string, unknown>>[] {
  return readRecordListProperty(result, 'items').filter(machine =>
    !(typeof machine.revokedAt === 'number' && machine.revokedAt > 0 || readNonEmptyString(machine.replacedByMachineId)));
}

function isMachineAnswering(machine: Readonly<Record<string, unknown>>): boolean {
  return machine.presence === 'online' || (machine.presence === undefined && machine.active === true);
}

export { tryNormalizeExecutionBackendOptionValue } from '../actions/resolveActionBackendTargetSelection.js';

export function readReviewNarratorOptions(value: unknown) {
  const items = readRecordListProperty(value, 'items').length > 0
    ? readRecordListProperty(value, 'items')
    : Array.isArray(value) ? value.filter(isRecord) : [];
  return items.flatMap((item) => {
    const capability = ReviewEngineCapabilitiesSchema.safeParse(item.capabilities);
    const readiness = ReviewEngineListItemSchema.shape.readiness.safeParse(item.readiness);
    const retentionPolicy = ExecutionRunRetentionPolicySchema.safeParse(item.retentionPolicy);
    const profileSourceCustody = PluginSourceCustodyV1Schema.safeParse(item.profileSourceCustody);
    return normalizeResolvedOptions([item]).map((option) => ({
      ...option,
      value: tryNormalizeExecutionBackendOptionValue(option.value) ?? option.value,
      capabilities: capability.success ? capability.data : { structuredNarration: false },
      ...(retentionPolicy.success ? { retentionPolicy: retentionPolicy.data } : {}),
      ...(readiness.success && readiness.data ? { readiness: readiness.data } : {}),
      ...(typeof item.unavailableCode === 'string' ? { unavailableCode: item.unavailableCode } : {}),
      ...(typeof item.profileId === 'string' ? { profileId: item.profileId } : {}),
      ...(profileSourceCustody.success ? { profileSourceCustody: profileSourceCustody.data } : {}),
    }));
  });
}

/**
 * The agent an inventory read is scoped to.
 *
 * `required` is the rule for every inventory that cannot be enumerated without
 * knowing whose it is — models, config options, session modes, connected
 * services. `optional` belongs to the profiles catalog alone: a Launch Profile
 * carries its own `supportedAgentIds`, so the agent narrows the answer rather
 * than making it possible, and a caller that picks a profile FIRST has no agent
 * to name yet. A contradictory pair is still refused in both modes.
 */
export async function buildAgentInventorySelectionArgs(params: Readonly<{
  deps: ActionExecutorDeps;
  actionId: ActionId | null;
  input: Record<string, unknown>;
  agentScope?: 'required' | 'optional';
}>): Promise<Readonly<{ agentId?: string; backendTargetKey?: string }> | ActionExecuteFailure> {
  const { deps, actionId, input } = params;
  const agentScope = params.agentScope ?? 'required';
  const invalidSelection = (field: string) => actionInputIssueFailure({ code: 'invalid_selection',
    path: [...(actionId ? ['draftInput'] : []), field] });
  if (actionId === 'session.spawn_new') {
    const agentTarget = AgentExecutionTargetV1Schema.safeParse(input.agentTarget);
    if (!agentTarget.success) return agentScope === 'optional' ? {} : invalidSelection('agentTarget');
    // A filter needs only which Agent it is, so a start that names no computer yet is filtered too.
    if (agentScope === 'optional') return { backendTargetKey: buildBackendTargetKeyV2(agentTarget.data) };
    const machineId = readDynamicOptionMachineId(input, actionId);
    const serverId = readNonEmptyString(readRecord(input.executionTarget).serverId);
    return await deps.resolveSessionSpawnAgentInventorySelection?.({
      agentTarget: agentTarget.data,
      ...(machineId ? { machineId } : {}),
      ...(serverId ? { serverId } : {}),
    }) ?? invalidSelection('agentTarget');
  }

  const resolved = resolveActionBackendTargetSelection({
    agentId: typeof input.agentId === 'string' ? input.agentId : undefined,
    backendTargetKey: typeof input.backendTargetKey === 'string' ? input.backendTargetKey : undefined,
  });
  if (!resolved.ok) return invalidSelection(resolved.path);
  const selection = resolved.selection;
  if (!selection.agentId && !selection.backendTargetKey && agentScope === 'required') return invalidSelection('backendTargetKey');
  return {
    ...(selection.agentId ? { agentId: selection.agentId } : {}),
    ...(selection.backendTargetKey ? { backendTargetKey: selection.backendTargetKey } : {}),
  };
}

function readDynamicOptionMachineId(
  input: Record<string, unknown>,
  actionId: ActionId | null,
  context?: ActionExecutorContext,
): string | undefined {
  if (actionId === 'session.spawn_new') {
    return readNonEmptyString(readRecord(input.executionTarget).machineId);
  }
  return readNonEmptyString(input.machineId)
    ?? (actionId === 'execution.run.start' ? readNonEmptyString(context?.defaultSessionMachineId) : undefined);
}

const RUN_AGENT_READINESS_DESCRIPTIONS = Object.freeze({
  needsSignIn: 'Needs sign-in on this machine',
  notInstalled: 'Not installed on this machine',
  unsupported: 'Not available for this machine',
} as const);

function readRunOptionsMachineId(input: unknown, ctx: ActionExecutorContext,
  machineDemand: NonNullable<ReturnType<typeof findActionSpec>>['machineRuntimeDemandForInput'],
): string | undefined {
  const target = machineDemand?.(input, ctx)?.target;
  if (target?.kind === 'machine') return target.machineId;
  if (target?.kind !== 'session') return undefined;
  if (ctx.expectedSessionAddress?.sessionId === target.sessionId && ctx.expectedSessionMachineId) {
    return ctx.expectedSessionMachineId;
  }
  return target.sessionId === ctx.defaultSessionId ? ctx.defaultSessionMachineId ?? undefined : undefined;
}

function readDynamicOptionModelId(
  input: Record<string, unknown>,
  actionId: ActionId | null,
): string | undefined {
  if (actionId !== 'session.spawn_new') {
    return typeof input.modelId === 'string' ? input.modelId : undefined;
  }

  const selectedModelId = readNonEmptyString(readRecord(readRecord(input.modelSelection).ref).modelId);
  if (selectedModelId) return selectedModelId;
  return readNonEmptyString(readRecord(readRecord(input.configuration).model).value);
}

export function readSpawnPreviewDirectory(input: Readonly<{ directory?: unknown; path?: unknown }>): string | undefined {
  return readWorkspacePathSpellingV1(input.directory) ?? readWorkspacePathSpellingV1(input.path) ?? undefined;
}

function readDynamicOptionDirectory(
  input: Record<string, unknown>,
  actionId: ActionId | null,
  optionsSourceId: string,
): string | undefined {
  if (actionId === 'session.spawn_new') {
    const intent = SessionDirectoryIntentV1Schema.safeParse(input.directory);
    return intent.success && intent.data.kind === 'path' ? intent.data.path : undefined;
  }
  if (optionsSourceId === 'sessions.spawn.capabilities.preview' || optionsSourceId === 'sessions.spawn.mcp_servers.preview') {
    return readSpawnPreviewDirectory(input);
  }
  return readNonEmptyString(input.directory) ?? readNonEmptyString(input.path);
}

/** One Run's facts for its choice; its option label is only a plain fallback for hosts that do not word them. */
function readExecutionRunOptionDetail(run: DaemonExecutionRunEntry, machineId: string, machineLabel: string | undefined): ExecutionRunOptionDetailV1 {
  const display = readRecord((run as Record<string, unknown>).display);
  const title = readNonEmptyString(display.title)?.trim() || readNonEmptyString(display.participantLabel)?.trim();
  return { runId: run.runId, ...(run.happySessionId ? { sessionId: run.happySessionId } : { machineId }), intent: run.intent, status: run.status, startedAtMs: run.startedAtMs,
    ...(title ? { title } : {}), ...(machineLabel ? { machineLabel } : {}) };
}

const SESSION_GROUP_LABELS = { needsYou: 'Needs you', working: 'Working', recent: 'Recent' } as const;

/**
 * The one rule for which Sessions the picker offers, whether a Session arrives in the inventory scan or in a
 * point read: archived Sessions are not offered (the scan also asks for `storage: 'active'`), a locked one is
 * offered as a disabled option, and a gone one never arrives. Returns null when the Session is not offered.
 */
function readSessionAwarenessOption(serverId: string, session: SessionAwarenessProjectionV1) {
  if (session.lifecycle === 'archived') return null;
  const readable = isSessionAwarenessContentReadableV1(session.encryption);
  const group = readSessionWorkStateGroupV1(readSessionAwarenessWorkStatusV1({ awareness: session }).bucket);
  const option: InputOption = {
    value: VoiceTrackedSessionAddressV1Schema.parse({ serverId, sessionId: session.sessionId }),
    // Awareness carries only a title somebody gave; without one the Session goes by its folder, as in the Session list.
    label: readable
      ? session.title ?? resolveWorkspacePathBasenameV1(session.workspace?.path ?? '') ?? UNTITLED_SESSION_OPTION_LABEL
      : session.sessionId,
    description: SESSION_GROUP_LABELS[group],
    ...(!readable ? { disabled: true } : {}),
  };
  return { group, option };
}

/** A read that asks first has no choices yet: the caller learns that it waits for approval, and for which request. */
async function settleOptionRead(execution: Promise<ActionExecuteResult>): Promise<ActionExecuteResult> {
  const result = await execution;
  return result.ok && isDeferredApprovalResult(result)
    ? { ok: false, errorCode: 'approval_request_created', error: 'approval_request_created', details: readRecord(result.result) } : result;
}

/**
 * The `sessions` source's point check: each picked Session is answered by the one-Session status read
 * instead of paging the whole Home, then judged by the same rule as the scan. A pick the Home reports gone
 * has no option; a read that cannot answer is that read's own failure, not a reason to scan.
 */
async function readSessionOptionsForValues(params: Readonly<{
  executor: Readonly<{ execute: (actionId: ActionId, input: unknown, ctx?: ActionExecutorContext) => Promise<ActionExecuteResult> }>;
  ctx: ActionExecutorContext;
  serverId: string;
  values: readonly JsonValue[];
  sameHome: ActionHomeEquivalence;
}>): Promise<Extract<ActionExecuteResult, { ok: false }> | readonly InputOption[]> {
  const options: InputOption[] = [];
  for (const value of params.values) {
    const address = VoiceTrackedSessionAddressV1Schema.safeParse(value);
    // The inventory only ever offers this Home's Sessions, so any other pick has no option there either.
    if (!address.success || !params.sameHome(address.data.serverId, params.serverId)) continue;
    params.ctx.signal?.throwIfAborted();
    const result = await settleOptionRead(params.executor.execute('session.status.get', { sessionId: address.data.sessionId }, params.ctx));
    if (!result.ok) {
      if (result.errorCode === 'session_not_found') continue;
      return result;
    }
    const status = readRecord(result.result);
    const awareness = SessionAwarenessProjectionV1Schema.safeParse(status.awareness);
    if (!awareness.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    // A host that resolves ids by prefix answers another Session when this exact id does not exist.
    if (awareness.data.sessionId !== address.data.sessionId) continue;
    const offered = readSessionAwarenessOption(params.serverId, awareness.data);
    if (offered) options.push(offered.option);
  }
  return options;
}

/** Field choices restrict, never replace, the type's schema and declared Resource choices. */
export async function resolveTypedInputFieldOptions(params: Omit<Parameters<typeof resolveInputOptions>[0], 'optionsSourceId'> &
  Readonly<{ field: InputFieldHint }>): ReturnType<typeof resolveInputOptions> {
  const { field, deps, ctx } = params;
  const identity = field.inputType;
  if (!identity || 'hostType' in identity) return { ok: false, errorCode: 'input_type_unavailable', error: 'input_type_unavailable' };
  const type = await deps.resolveInputType?.(identity, ctx);
  if (!type || type.identity.pluginId !== identity.pluginId || type.identity.localId !== identity.localId)
    return { ok: false, errorCode: 'input_type_unavailable', error: 'input_type_unavailable' };
  let typeOptions: readonly InputOption[] | undefined;
  let nextCursor: string | undefined;
  let emptyAction: InputOptionsEmptyAction | undefined;
  if (type.definition.options) {
    const sessionId = params.resolveSessionId(params.input, ctx);
    const resolved = await resolveInputTypeOptions({ deps, ctx, identity, query: params.query, readFailure: params.readFailure,
      ...(sessionId ? { sessionId } : {}) });
    if (!resolved.ok) return resolved;
    typeOptions = resolved.result;
    nextCursor = resolved.nextCursor;
    emptyAction = resolved.emptyAction;
  }
  let options = field.options ?? typeOptions ?? [];
  if (field.options === undefined && field.optionsSourceId) {
    const resolved = await resolveInputOptions({ ...params, optionsSourceId: field.optionsSourceId });
    if (!resolved.ok) return resolved;
    options = resolved.result;
  }
  const current = await deps.resolveInputType?.(identity, ctx);
  if (ctx.signal?.aborted || current?.occurrenceId !== type.occurrenceId)
    return { ok: false, errorCode: 'input_type_retired', error: 'input_type_retired' };
  return { ok: true, ...(nextCursor === undefined ? {} : { nextCursor }),
    ...(emptyAction === undefined ? {} : { emptyAction }),
    result: narrowInputFieldOptions({ field, type, options: typeOptions ?? options, candidates: options }),
    ...(field.options !== undefined || !field.optionsSourceId && !type.definition.options ? { optionsSourceId: null } : {}) };
}

/** Reads the vitals Action with the caller's own access, which decides about it; no Action has a field for it. */
export const MACHINE_VOLUMES_OPTIONS_SOURCE_ID = 'machines.volumes.available';

/** Choices that name what Happier or this Session offers. Every other source names the Account's own things, such as its accounts, Machines, Sessions or people. */
const anyonesOptionSources: ReadonlySet<string> = new Set([EXECUTION_BACKENDS_ENABLED_OPTIONS_SOURCE_ID, 'agents.backends.enabled',
  'agents.session_modes.available', 'agents.config_options.available', 'session.modes.available', 'review.engines.available',
  REVIEW_REPOSITORY_TRANSCRIPT_ENGINES_OPTIONS_SOURCE_ID_V1,
  SESSION_CONFIG_OPTION_IDS_SOURCE_ID, SESSION_CONFIG_OPTION_VALUES_SOURCE_ID, 'workflows.builtins.available',
  'machines.setup.software.available', 'machines.setup.recipes.available', 'usage.query.period', 'usage.query.breakdown',
  'browser.profiles.available', 'desktop.displays.list']);

/** What a token limited to some Sessions or computers may also choose from: the computer or Session it named. Its Sessions and computers it lists with their own Actions. */
const limitedTokenOptionSources: ReadonlySet<string> = new Set([...anyonesOptionSources,
  MACHINE_VOLUMES_OPTIONS_SOURCE_ID, 'agents.models.available', 'sessions.spawn.paths.recent',
  'sessions.spawn.capabilities.preview', 'sessions.spawn.mcp_servers.preview',
  // Deployment reads keep their own Environment admission.
  DEPLOYMENT_TELEMETRY_ENVIRONMENTS_OPTIONS_SOURCE_ID_V1, DEPLOYMENT_TELEMETRY_ROUTES_OPTIONS_SOURCE_ID_V1]);

/** Every other source names things of the whole Account. A plugin's own choices come only with a field of an Action the token was given. */
export function readLimitedTokenOptionsRefusal(ctx: ActionExecutorContext, optionsSourceId: string): ActionExecuteFailure | null {
  if ((ctx.externalActionCredential?.grant?.targets ?? null) === null
    || limitedTokenOptionSources.has(optionsSourceId)) return null;
  return { ok: false, errorCode: 'credential_scope_denied',
    error: readApiTokenGrantDenialMessageV1('target_not_granted', 'action.options.resolve') ?? 'credential_scope_denied',
    details: { reason: 'target_not_granted', actionId: 'action.options.resolve' } };
}

export async function resolveInputOptions(params: Readonly<{
  deps: ActionExecutorDeps;
  ctx: ActionExecutorContext;
  sameHome?: ActionHomeEquivalence;
  actionId: ActionId | null;
  optionsSourceId: string;
  input: Record<string, unknown>;
  consumer?: InputOptionsConsumerV1;
  query?: InputTypeOptionsQueryV1;
  /** Picked values to check: a source that can answer them directly does not read its whole inventory. */
  values?: readonly JsonValue[];
  includeSpawnModelCatalog?: boolean;
  /** Sources owned by a client Action use the same admitted transport from headless hosts. */
  executeOwnerAction?: (actionId: ActionId, input: unknown, context?: ActionExecutorContext) => Promise<ActionExecuteResult>;
  readFailure: (result: unknown) => Extract<ActionExecuteResult, { ok: false }> | null;
  resolveSessionId: (input: unknown, ctx: ActionExecutorContext) => string | null;
  reviewScope: (input: unknown) => import('../reviews/reviewEngines.js').ReviewEngineScope;
}>): Promise<Extract<ActionExecuteResult, { ok: false }> | Readonly<{
  ok: true;
  result: readonly InputOption[];
  optionsSourceId?: null;
  nextCursor?: string;
  emptyAction?: InputOptionsEmptyAction;
  modelCatalog?: NonNullable<PublicActionResultById['action.options.resolve']['modelCatalog']>;
  teamCatalogFailureCause?: NonNullable<PublicActionResultById['action.options.resolve']['teamCatalogFailureCause']>;
  machineRecipeDetails?: NonNullable<PublicActionResultById['action.options.resolve']['machineRecipeDetails']>;
  executionRunDetails?: readonly ExecutionRunOptionDetailV1[];
  executionRunListIncomplete?: true;
}>> {
  const { deps, ctx, actionId, optionsSourceId } = params;
  const otherPersonRefusal = readAccountChangeRefusalV1(ctx);
  if (otherPersonRefusal && !anyonesOptionSources.has(optionsSourceId)) return otherPersonRefusal;
  const limitRefusal = readLimitedTokenOptionsRefusal(ctx, optionsSourceId);
  if (limitRefusal) return limitRefusal;
  const sameHome = params.sameHome ?? areServerProfileIdentifiersEquivalent;
  const input = projectInputOptionsDependencies(params.input);
  const machineId = readDynamicOptionMachineId(input, actionId, ctx);
  const serverId = actionId === 'session.spawn_new'
    ? readNonEmptyString(readRecord(input.executionTarget).serverId)
    : readNonEmptyString(ctx.serverId);
  const modelId = readDynamicOptionModelId(input, actionId);
  const directory = readDynamicOptionDirectory(input, actionId, optionsSourceId);

  if (optionsSourceId === 'browser.profiles.available') {
    if (!machineId) return { ok: false, errorCode: 'missing_option_dependency', error: 'missing_option_dependency',
      details: { requiredDraftPath: 'machineId' } };
    const ownerContext = { ...ctx, externalActionTarget: ctx.externalActionTarget ?? { kind: 'machine' as const, machineId } };
    let result: unknown;
    if (params.executeOwnerAction) {
      const executed = await params.executeOwnerAction('browser.extensions.list', { machineId }, ownerContext);
      if (!executed.ok) return executed;
      result = executed.result;
    } else if (deps.runtimeActionExecute) {
      result = await deps.runtimeActionExecute({ actionId: 'browser.extensions.list', input: { machineId }, context: ownerContext });
    } else {
      return { ok: false, errorCode: 'unavailable', error: 'browser.profiles.available' };
    }
    const failure = params.readFailure(result);
    if (failure) return failure;
    const parsed = BrowserExtensionsListResultV1Schema.safeParse(result);
    if (!parsed.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    if (parsed.data.status === 'unavailable') return { ok: false, errorCode: parsed.data.code,
      error: parsed.data.message ?? parsed.data.code };
    if (parsed.data.profiles === undefined) return { ok: false, errorCode: 'unavailable', error: 'browser.profiles.available' };
    return { ok: true, result: parsed.data.profiles.map(profile => ({ value: profile.profileId,
      label: profile.displayName ?? profile.profileId })) };
  }

  if (optionsSourceId === ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1) {
    if (!params.executeOwnerAction) {
      return { ok: false, errorCode: 'unavailable', error: ARTIFACT_FOLDERS_OPTIONS_SOURCE_ID_V1 };
    }
    const executed = await params.executeOwnerAction('artifact.folders.list', {});
    if (!executed.ok) return executed;
    const result = executed.result;
    const failure = params.readFailure(result);
    if (failure) return failure;
    const parsed = ArtifactFolderListResultV1Schema.safeParse(result);
    if (!parsed.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    if (parsed.data.status === 'unavailable') return { ok: false, errorCode: parsed.data.reason, error: parsed.data.reason };
    return { ok: true, result: projectArtifactFolderChoicesV1(parsed.data.items) };
  }


  if (optionsSourceId === ANALYTICS_VIEW_ARTIFACT_KIND_V1) {
    if (!params.executeOwnerAction) return { ok: false, errorCode: 'unavailable', error: optionsSourceId };
    const artifactIds = params.values?.filter((value): value is string => typeof value === 'string' && value.length > 0);
    if (artifactIds?.length === 0) return { ok: true, result: [] };
    // Validate a pinned View by exact identity, even when it is on another inventory page.
    const selection = artifactIds ? { artifactIds } : {
      kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1,
      ...(params.query?.cursor === undefined ? {} : { cursor: params.query.cursor }),
      ...(params.query?.query === undefined ? {} : { search: params.query.query }),
      ...(typeof params.input.limit === 'number' ? { limit: params.input.limit } : {}),
    };
    const executed = await params.executeOwnerAction('artifact.list', selection);
    if (!executed.ok) return executed;
    const parsed = ArtifactActionOutputSchemasV1['artifact.list'].safeParse(executed.result);
    if (!parsed.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    const { nextCursor } = parsed.data;
    return { ok: true, result: projectAnalyticsViewOptionsV1(parsed.data, 'readable'),
      ...(nextCursor === undefined ? {} : { nextCursor }) };
  }

  if (optionsSourceId === 'desktop.displays.list') {
    let result: unknown;
    if (params.executeOwnerAction) {
      const executed = await params.executeOwnerAction('desktop.displays.list', {});
      if (!executed.ok) return executed;
      result = executed.result;
    } else if (deps.desktopDisplaysList) {
      result = await deps.desktopDisplaysList({ context: ctx });
    } else {
      return { ok: false, errorCode: 'unavailable', error: 'desktop.displays.list' };
    }
    const failure = params.readFailure(result);
    if (failure) return failure;
    const parsed = DesktopDisplaysListResultSchema.safeParse(result);
    if (!parsed.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    const { displays, automaticResolvesTo } = parsed.data;
    const automatic = displays.find(display => display.storageKey === automaticResolvesTo);
    return { ok: true, result: [
      { value: 'automatic', label: 'Automatic', ...(automatic ? { description: automatic.name } : {}) },
      ...(displays.some(display => display.builtIn) ? [{ value: 'built_in', label: 'Built-in display' }] : []),
      { value: 'main', label: 'Display with the Happier window' },
      ...displays.map(display => ({ value: `named:${display.storageKey}`, label: display.name,
        description: display.connected ? 'Connected' : 'Not connected' })),
    ] };
  }

  if (optionsSourceId === 'machines.setup.software.available' || optionsSourceId === 'machines.setup.recipes.available') {
    return resolveMachineSetupSoftwareOptions({ deps, ctx, actionId, input, values: params.values,
      softwareOnly: optionsSourceId === 'machines.setup.software.available' });
  }

  if (optionsSourceId === 'usage.query.period' || optionsSourceId === inputTypeOptionsSourceId({ hostType: 'usageQuery', field: 'period' })) {
    const draft = isRecord(params.input.query) ? params.input.query : params.input;
    return { ok: true, result: readUsagePeriodOptions(draft.period) };
  }

  if (optionsSourceId === 'usage.query.breakdown') {
    const draft = isRecord(params.input.query) ? params.input.query : params.input;
    return { ok: true, result: readUsageGroupByOptions(draft.breakdown) };
  }

  const usageField = optionsSourceId === 'usage.filters.agents' ? 'agents'
    : optionsSourceId === 'usage.filters.machines' ? 'machines'
    : optionsSourceId === 'usage.filters.projects' ? 'projects'
    : optionsSourceId === 'usage.filters.sources' ? 'sources' : null;
  if (usageField) {
    // Inventory is the same authorized accounting read the Usage toolbar consumes; no execution
    // target catalog or consumer-owned picker decides what a usage identity means.
    const draft = isRecord(params.input.query) ? params.input.query : params.input;
    const selected = Array.isArray(draft[usageField]) ? draft[usageField].filter((value): value is string => typeof value === 'string') : [];
    if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    const widgetSources = usageField === 'sources' && params.consumer?.kind === 'widget';
    const readAppOptions = () => resolveDeploymentTelemetryEnvironmentOptionsV1({ deps, ctx, readFailure: params.readFailure,
      valueKind: 'usageSource' });
    // An empty picker offers both source families. A selection keeps subsequent choices in that family.
    if (widgetSources && readUsageAppCallsEnvironmentIds(selected)) return readAppOptions();
    // The typed port admits its transport once. Only an external Action needs
    // result re-admission and envelope projection, not an in-process picker.
    const [batch, apps] = await Promise.all([
      deps.usageActions?.query({ queries: [buildUsageScopeInventoryQuery(draft)] }, ctx),
      widgetSources && selected.length === 0 ? readAppOptions() : undefined,
    ]);
    if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    if (!batch || 'ok' in batch) {
      if (apps?.ok && apps.result.length > 0) return apps;
      return batch ?? { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    }
    // Usage a checkout was stamped with before it joined a Project is offered under that Project (owner 11-08).
    let anchorOf: ((key: string) => string) | undefined;
    let projectFacts: UsageProjectOptionFacts | undefined;
    const projectHome = readNonEmptyString(ctx.serverId);
    if (usageField === 'projects' && projectHome && deps.projectWorkspaceRefs) {
      const census = await deps.projectWorkspaceRefs({ serverId: projectHome, includeUsageProjects: true }, ctx);
      ctx.signal?.throwIfAborted();
      if ('workspaceRefs' in census) {
        projectFacts = census.usageProjects;
        const refs = census.workspaceRefs.flatMap(row => {
          const ref = WorkspaceRefV1Schema.safeParse(row);
          return ref.success ? [ref.data] : [];
        });
        const resolve = createProjectAnchorOfKeyV1(refs);
        anchorOf = key => resolve(projectHome, key);
      }
    }
    const needsBaselineMachineNames = projectFacts && Array.from(projectFacts.values()).some(fact => fact.baselineMachineId);
    const machineNames: Record<string, string> = Object.create(null);
    if (deps.machinesList && (usageField === 'machines' || (serverId && needsBaselineMachineNames))) {
      if (!serverId) return { ok: false, errorCode: 'server_not_selected', error: 'server_not_selected' };
      const machines = await deps.machinesList({ serverId, purpose: 'input' }, ctx).catch(error => {
        if (usageField === 'projects' && readRpcErrorCode(error) === 'machine_inventory_unavailable') return null;
        throw error;
      });
      const failure = params.readFailure(machines);
      if (failure && usageField === 'machines') return failure;
      ctx.signal?.throwIfAborted();
      // This catalog names only the existing accounting identities; it cannot add choices.
      for (const machine of readRecordListProperty(machines, 'items')) {
        const id = readNonEmptyString(machine.machineId) ?? readNonEmptyString(machine.id);
        const label = readNonEmptyString(machine.label);
        if (id && label && (usageField === 'machines' || (label !== id && machine.named !== false))) machineNames[id] = label;
      }
    }
    const labels = readUsageScopeOptions(batch.results, usageField, selected, anchorOf, { projectFacts, machineNames });
    if (usageField === 'machines') for (const key of labels.keys()) {
      if (machineNames[key]) labels.set(key, machineNames[key]);
    }
    return { ok: true, result: [...Array.from(labels, ([value, label]) => ({ value, label })), ...(apps?.ok ? apps.result : [])] };
  }

  if (optionsSourceId === 'host-input:workspace') {
    const selectedServerId = readNonEmptyString(ctx.serverId);
    if (!selectedServerId) return { ok: false, errorCode: 'server_not_selected', error: 'server_not_selected' };
    if (!deps.projectWorkspaceRefs) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:projects.list' };
    const result = await deps.projectWorkspaceRefs({ serverId: selectedServerId }, ctx);
    const failure = params.readFailure(result);
    if (failure) return failure;
    ctx.signal?.throwIfAborted();
    // Machine names only tell apart the same checkout on two machines; an unreadable list leaves the path to do that.
    // A host marks a row `named: false` when its label is not a real name (hidden or still loading), and supplies the word
    // for a machine it does not list (`unlistedLabel`), so every checkout is named the way the host's own screens name it.
    const machineList = deps.machinesList ? await deps.machinesList({ serverId: selectedServerId, purpose: 'input' }, ctx) : undefined;
    const machineLabels = new Map<string | undefined, string>();
    let unlistedLabel: string | undefined;
    if (machineList !== undefined && !params.readFailure(machineList)) {
      unlistedLabel = readNonEmptyString(readRecord(machineList).unlistedLabel);
      for (const machine of readRecordListProperty(machineList, 'items')) {
        const id = readNonEmptyString(machine.machineId) ?? readNonEmptyString(machine.id);
        const label = readNonEmptyString(machine.label);
        if (id && label && machine.named !== false) machineLabels.set(id, label);
      }
    }
    const options: InputOption[] = [];
    for (const row of readRecordListProperty(result, 'workspaceRefs')) {
      const ref = WorkspaceRefV1Schema.safeParse(row);
      if (!ref.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
      // Recency changes whenever the checkout is opened; a saved pin must keep matching its option.
      const { lastOpenedAtMs: _recency, ...stable } = ref.data;
      const machineLabel = machineLabels.get(ref.data.machineId) ?? unlistedLabel;
      options.push({ value: projectNativeJsonValueForTransport(stable), label: ref.data.label ?? ref.data.rootPath.split(/[\\/]+/).filter(Boolean).at(-1) ?? ref.data.rootPath,
        description: machineLabel ? `${machineLabel} · ${ref.data.rootPath}` : ref.data.rootPath });
    }
    return { ok: true, result: options };
  }

  const machineIdOptions = optionsSourceId === inputTypeOptionsSourceId({ hostType: 'machine', field: 'machineId' });
  if (optionsSourceId === 'host-input:machine' || machineIdOptions || optionsSourceId === DEPLOYMENT_TARGET_MACHINES_OPTIONS_SOURCE_ID_V1) {
    const selectedServerId = readNonEmptyString(ctx.serverId);
    if (!selectedServerId) return { ok: false, errorCode: 'server_not_selected', error: 'server_not_selected' };
    if (!deps.machinesList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:machines.list' };
    const result = await deps.machinesList({ serverId: selectedServerId,
      ...(ctx.surface === 'voice' ? {} : { purpose: 'input' as const }) }, ctx);
    const failure = params.readFailure(result);
    if (failure) return failure;
    ctx.signal?.throwIfAborted();
    const options = readMachineChoices(result, (machine) => {
      const target = MachineTargetV1Schema.safeParse({ serverId: readNonEmptyString(machine.serverId) ?? selectedServerId,
        machineId: readNonEmptyString(machine.machineId) ?? readNonEmptyString(machine.id) });
      if (!target.success || !sameHome(target.data.serverId, selectedServerId)) return 'invalid';
      const label = readNonEmptyString(machine.label) ?? target.data.machineId;
      if (optionsSourceId === DEPLOYMENT_TARGET_MACHINES_OPTIONS_SOURCE_ID_V1) {
        const installed = DeploymentTargetLinkMachineV1Schema.safeParse({
          machineId: target.data.machineId, installationId: machine.installationId,
        });
        return installed.success ? { value: [installed.data], label } : null;
      }
      return { value: machineIdOptions ? target.data.machineId : target.data, label };
    });
    if (!options) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    return { ok: true, result: options };
  }

  if (optionsSourceId === DEPLOYMENT_TELEMETRY_ENVIRONMENTS_OPTIONS_SOURCE_ID_V1) {
    return await resolveDeploymentTelemetryEnvironmentOptionsV1({ deps, ctx, readFailure: params.readFailure });
  }

  if (optionsSourceId === DEPLOYMENT_TELEMETRY_ROUTES_OPTIONS_SOURCE_ID_V1) {
    return await resolveDeploymentTelemetryRouteOptionsV1({ deps, ctx, input, readFailure: params.readFailure });
  }

  if (optionsSourceId === inputTypeOptionsSourceId({ hostType: 'homeId' })) {
    const serverId = readNonEmptyString(ctx.serverId);
    if (!serverId) return { ok: false, errorCode: 'server_not_selected', error: 'server_not_selected' };
    if (!deps.inputHomeLabel) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:home_input' };
    const draftedServerId = readNonEmptyString(params.query?.draftInput?.serverId);
    const value = draftedServerId && sameHome(draftedServerId, serverId) ? draftedServerId : serverId;
    return { ok: true, result: [{ value, label: deps.inputHomeLabel(serverId) }] };
  }

  const savedHealthSource = optionsSourceId === inputTypeOptionsSourceId({ hostType: 'savedHealthSourceId' });
  if (optionsSourceId === SAVED_HEALTH_CHECKS_OPTIONS_SOURCE_ID_V1 || savedHealthSource) {
    // A form that asks for an Environment first offers that Environment's own Checks, readable by its collector.
    const collector = savedHealthSource && input.environment !== undefined
      ? await readDeploymentTelemetryCollectorV1({ deps, ctx, input, readFailure: params.readFailure }) : null;
    if (collector && !collector.ok) return collector;
    return await resolveSavedHealthCheckOptionsV1({ deps, ctx, readFailure: params.readFailure,
      ...(savedHealthSource ? { valueKind: 'transitionSource' } : {}),
      ...(collector ? { filter: { scope: SAVED_ENVIRONMENT_KEY_FLOW_SCOPE_V1, environmentId: collector.environmentId,
        collectorMachineId: collector.collectorMachineId } }
        : !savedHealthSource && input.scope === SAVED_ENVIRONMENT_KEY_FLOW_SCOPE_V1 ? { filter: { scope: input.scope } } : {}) });
  }

  if (optionsSourceId === MACHINE_VOLUMES_OPTIONS_SOURCE_ID) {
    const machine = MachineTargetV1Schema.safeParse(input.machine);
    if (!machine.success) return { ok: false, errorCode: 'missing_option_dependency', error: 'missing_option_dependency',
      details: { requiredDraftPath: 'machine' } };
    const { createActionExecutor } = await import('../actions/actionExecutor.js');
    const result = await settleOptionRead(createActionExecutor(deps).execute('machines.vitals.get', { ...machine.data, view: 'overview' }, ctx));
    if (!result.ok) return result;
    const snapshot = MachineVitalsSnapshotV1Schema.safeParse(result.result);
    if (!snapshot.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    const disk = snapshot.data.sample?.disk;
    if (!disk?.reported) return { ok: false, errorCode: 'machine_volumes_unavailable', error: 'machine_volumes_unavailable' };
    return { ok: true, result: disk.volumes.map(volume => ({ value: volume.id, label: volume.label, description: volume.mount })) };
  }

  // The admitted consumer owns the qualified values it compares with a saved pin.
  // Transport still uses ctx's captured profile; profile aliases are not input identity.
  const sessionServerId = readNonEmptyString(params.consumer?.kind === 'widget'
    ? params.consumer.selectedSession?.serverId ?? params.consumer.surface.serverId : ctx.serverIdentityId ?? ctx.serverId);
  if (optionsSourceId === SESSION_ID_INPUT_OPTIONS_SOURCE_ID
    || optionsSourceId === inputTypeOptionsSourceId({ hostType: 'usageQuery', field: 'session' })) {
    // Action targets and Usage filters store an id on the current Home. Project the
    // same admitted inventory once, retaining its labels, availability and ranking.
    // A present person's saved pick needs only that Session; other callers keep the list their grants admit.
    const values = sessionServerId && isPresentUserHostInvocation(ctx) && !ctx.sessionListAccess
      ? params.values?.map(sessionId => ({ serverId: sessionServerId, sessionId })) : undefined;
    const sessions = await resolveInputOptions({ ...params, optionsSourceId: 'sessions', values });
    if (!sessions.ok) return sessions;
    return { ok: true, result: sessions.result.map(option => ({ ...option,
      value: VoiceTrackedSessionAddressV1Schema.parse(option.value).sessionId })) };
  }

  if (optionsSourceId === EXECUTION_RUN_ID_INPUT_OPTIONS_SOURCE_ID) {
    // The App's Runs screen reads each answering Machine's own Run list (machines.runs.list, a read with no
    // approval); a person opening a picker is only reading, so it reads the same list through the same owner.
    if (!deps.machinesList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:machines.list' };
    const inventory = await deps.machinesList({ purpose: 'input' }, ctx);
    const inventoryFailure = params.readFailure(inventory);
    if (inventoryFailure) return inventoryFailure;
    const machines = readCurrentMachines(inventory).flatMap(machine => {
      const id = readNonEmptyString(machine.machineId) ?? readNonEmptyString(machine.id);
      return id ? [{ id, label: readNonEmptyString(machine.label) ?? id, answers: isMachineAnswering(machine) }] : [];
    });
    // A form without a Session field answers a detached Run (permission.respond). A form with one offers the
    // Session it names or opened from, or detached Runs for an explicit null, by the Run Actions' own scope rule.
    const formHasSession = actionId === null
      || (findActionSpec(actionId)?.inputHints?.fields ?? []).some(field => field.path === 'sessionId');
    const requestedSession = input.sessionId;
    const sessionScope = !formHasSession ? null
      : requestedSession === null || readNonEmptyString(requestedSession) !== undefined || readNonEmptyString(ctx.defaultSessionId) !== undefined
        ? resolveExecutionRunScope(input, ctx) : undefined;
    let readFrom = machines.filter(machine => machine.answers);
    if (typeof sessionScope === 'string') {
      // A named Session's Runs live on its own Machine: read that one and let its own cause speak.
      const target = await resolveSessionControlTarget(deps, sessionScope === ctx.defaultSessionId && ctx.defaultSessionMachineId
        ? { ...ctx, expectedSessionMachineId: ctx.defaultSessionMachineId } : ctx, sessionScope);
      if (!target.ok) return target;
      const machine = machines.find(candidate => candidate.id === target.machineId);
      if (machine && !machine.answers) return { ok: false, errorCode: 'machine_offline', error: 'machine_offline' };
      readFrom = [machine ?? { id: target.machineId, label: target.machineId, answers: true }];
    } else if (readFrom.length === 0 && machines.length > 0) {
      return { ok: false, errorCode: 'machine_offline', error: 'machine_offline' };
    }
    const readOwner = params.executeOwnerAction
      ?? (await import('../actions/actionExecutor.js')).createActionExecutor(deps).execute;
    const reads = await Promise.all(readFrom.map(async machine => ({ machine,
      read: await settleOptionRead(readOwner('machines.runs.list', { machineId: machine.id }, ctx)) })));
    ctx.signal?.throwIfAborted();
    const answered = reads.flatMap(({ machine, read }) => read.ok ? [{ machine, runs: readRecordListProperty(read.result, 'runs') as unknown as DaemonExecutionRunEntry[] }] : []);
    if (answered.length === 0 && reads[0] && !reads[0].read.ok) return reads[0].read;
    const nameMachines = answered.length > 1;
    const details = answered
      .flatMap(({ machine, runs }) => runs
        .filter(run => sessionScope === undefined || run.happySessionId === sessionScope)
        .map(run => readExecutionRunOptionDetail(run, machine.id, nameMachines ? machine.label : undefined)))
      .sort((left, right) => right.startedAtMs - left.startedAtMs);
    const incomplete = answered.length < reads.length || (typeof sessionScope !== 'string' && reads.length < machines.length);
    return { ok: true, executionRunDetails: details, ...(incomplete ? { executionRunListIncomplete: true } : {}),
      result: details.map(detail => ({ value: detail.runId, label: detail.title ?? detail.intent, description: detail.status })) };
  }

  const inputTypeIdentity = parseInputTypeOptionsSourceId(optionsSourceId);
  if (inputTypeIdentity) {
    const sessionId = params.resolveSessionId(input, ctx);
    return resolveInputTypeOptions({ deps, ctx, identity: inputTypeIdentity, query: params.query, readFailure: params.readFailure,
      ...(sessionId ? { sessionId } : {}) });
  }

  if (optionsSourceId === 'sessions') {
    if (!sessionServerId) return { ok: false, errorCode: 'server_not_selected', error: 'server_not_selected' };
    // Enter through the existing Action owner so credential grants, the caller's
    // admitted corpus and marked-query admission also govern option discovery.
    const { createActionExecutor } = await import('../actions/actionExecutor.js');
    const executor = createActionExecutor(deps);
    if (params.values) {
      const direct = await readSessionOptionsForValues({ executor, ctx, serverId: sessionServerId, values: params.values, sameHome });
      return 'ok' in direct ? direct : { ok: true, result: direct };
    }
    const groups: Record<'needsYou' | 'recent', InputOption[]> = { needsYou: [], recent: [] };
    const consumer = params.consumer;
    const project = consumer?.kind === 'widget' && consumer.surface.owner.kind === 'project'
      ? { serverId: consumer.surface.serverId, projectKey: consumer.surface.owner.projectId }
      : undefined;
    // Project membership belongs to session.list's admitted metadata/workspace owner.
    // Read it through that owner, then order the same Home corpus without narrowing it.
    const projectSessionIds = new Set<string>();
    // A pin promoted on the first page can also appear at its ordinary position.
    const offeredSessionIds = new Set<string>();
    for (const projectFilter of project ? [project, undefined] : [undefined]) {
      let cursor: string | undefined;
      do {
        ctx.signal?.throwIfAborted();
        const result = await settleOptionRead(executor.execute('session.list', { view: 'awareness', ...(projectFilter ? { project: projectFilter } : {}), query: {
          v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
          audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, includeAttention: false,
          // The picker reads the whole inventory, one round trip per page: ask for the largest page the Home's list allows.
          limit: SESSION_LIST_PAGE_MAX_LIMIT,
          ...(cursor ? { cursor } : {}),
        } }, ctx));
        if (!result.ok) return result;
        const page = parseSessionAwarenessListResultV1(result.result);
        if (!page || (page.hasNext && !page.nextCursor)) {
          return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
        }
        for (const session of page.sessions) {
          if (projectFilter) {
            projectSessionIds.add(session.sessionId);
            continue;
          }
          if (offeredSessionIds.has(session.sessionId)) continue;
          const offered = readSessionAwarenessOption(sessionServerId, session);
          if (!offered) continue;
          offeredSessionIds.add(session.sessionId);
          // Promote Needs you once; all other statuses keep the list owner's recent order.
          groups[offered.group === 'needsYou' ? 'needsYou' : 'recent'].push(offered.option);
        }
        cursor = page.hasNext ? page.nextCursor ?? undefined : undefined;
      } while (cursor);
    }
    ctx.signal?.throwIfAborted();
    const options = [...groups.needsYou, ...groups.recent];
    const belongsToProject = (option: InputOption) => projectSessionIds.has(VoiceTrackedSessionAddressV1Schema.parse(option.value).sessionId);
    return { ok: true, result: project
      ? [...options.filter(belongsToProject), ...options.filter(option => !belongsToProject(option))]
      : options };
  }

  if (optionsSourceId === 'workflows.builtins.available' || optionsSourceId === 'workflows.references.available') {
    const { getBuiltinWorkflowCatalogV1 } = await import('../workflows/builtins/catalog.js');
    const builtinOptions = () => getBuiltinWorkflowCatalogV1().map(entry => ({ value: entry.id, label: entry.id }));
    if (optionsSourceId === 'workflows.builtins.available') {
      ctx.signal?.throwIfAborted();
      return { ok: true, result: builtinOptions() };
    }
    if (!deps.workflowAction) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:workflows.references.available' };
    }
    const { WorkflowDefinitionListResultV1Schema } = await import('../workflows/actionsV1.js');
    const options: Array<{ value: string; label?: string }> = [];
    // A saved-definition field (workflow.definition.get and its siblings) offers saved workflows only, by name.
    const savedOnly = isWorkflowSavedDefinitionActionId(actionId);
    let cursor: string | undefined;
    do {
      ctx.signal?.throwIfAborted();
      const result = await deps.workflowAction({ actionId: 'workflow.definition.list',
        input: cursor ? { cursor } : {}, context: ctx });
      const failure = params.readFailure(result);
      if (failure) return failure;
      const page = WorkflowDefinitionListResultV1Schema.parse(result);
      for (const plugin of savedOnly ? [] : page.pluginWorkflows ?? []) {
        options.push({ value: plugin.workflow, label: plugin.title });
      }
      for (const definition of page.definitions) {
        // Run source.workflow is the catalog arm; saved Runs require an exact
        // Artifact revision through source.definitionId instead.
        const ref = parseWorkflowDefinitionRefV1(definition.definitionId);
        if (actionId !== 'workflow.run.start' && ref?.kind === 'artifact') {
          options.push({ value: formatWorkflowDefinitionRefV1(ref),
            ...(definition.metadata ? { label: definition.metadata.title } : {}) });
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    ctx.signal?.throwIfAborted();
    if (!savedOnly) options.push(...builtinOptions());
    return { ok: true, result: normalizeResolvedOptions(options) };
  }

  if (optionsSourceId === 'notifications.channels.available') {
    if (!deps.notificationChannelsList) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:notifications.channels.available' };
    }
    const result = await deps.notificationChannelsList(ctx);
    const failure = params.readFailure(result);
    return failure ?? { ok: true, result: normalizeResolvedOptions(result) };
  }

  if (optionsSourceId === EXECUTION_BACKENDS_ENABLED_OPTIONS_SOURCE_ID || optionsSourceId === 'agents.backends.enabled') {
    if (!deps.agentsBackendsList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:agents.backends.list' };
    const runMachineDemand = optionsSourceId === EXECUTION_BACKENDS_ENABLED_OPTIONS_SOURCE_ID && actionId
      ? findActionSpec(actionId)?.machineRuntimeDemandForInput : undefined;
    // The declaration needs the authored placement, which is not an inventory filter.
    // A direct read has no Action to declare its placement: it is about the Machine it names, or its Session's.
    const directMachineId = optionsSourceId === EXECUTION_BACKENDS_ENABLED_OPTIONS_SOURCE_ID && !actionId
      ? machineId ?? (input.sessionId !== undefined && input.sessionId === ctx.defaultSessionId ? ctx.defaultSessionMachineId ?? undefined : undefined)
      : undefined;
    const wantsReadOnly = optionsSourceId === EXECUTION_BACKENDS_ENABLED_OPTIONS_SOURCE_ID && actionId === null
      && input.backgroundRunWorkspaceWrites === 'deny';
    const sessionId = readNonEmptyString(input.sessionId);
    let scopedMachineId = directMachineId;
    if (wantsReadOnly && sessionId && !scopedMachineId) {
      // A placement we cannot read leaves the Agent's eligibility unknown.
      const readOwner = params.executeOwnerAction
        ?? (await import('../actions/actionExecutor.js')).createActionExecutor(deps).execute;
      const status = await readOwner('session.status.get', { sessionId }, ctx);
      ctx.signal?.throwIfAborted();
      if (status.ok) {
        const session = readRecord(readRecord(status.result).session);
        if (session.id === sessionId) scopedMachineId = readNonEmptyString(session.machineId);
      }
    }
    const backgroundRunWorkspaceWrites = wantsReadOnly && scopedMachineId !== undefined ? 'deny' as const : undefined;
    const readsReadiness = runMachineDemand !== undefined || scopedMachineId !== undefined;
    const optionsMachineId = runMachineDemand ? readRunOptionsMachineId(params.input, ctx, runMachineDemand) : scopedMachineId ?? machineId;
    const args = {
      ...(typeof input.includeDisabled === 'boolean' ? { includeDisabled: input.includeDisabled } : { includeDisabled: false }),
      ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
      ...(input.sessionCreateOnly === true || actionId && isSessionSpawnNewActionIdV1(actionId) ? { sessionCreateOnly: true } : {}),
      ...(optionsMachineId === undefined ? {} : { machineId: optionsMachineId }),
      ...(backgroundRunWorkspaceWrites === undefined ? {} : { backgroundRunWorkspaceWrites }),
    };
    const result = readsReadiness
      ? await listAgentBackendsWithReadinessV1(deps, args, ctx, actionId === null)
      : await deps.agentsBackendsList(args);
    const failure = params.readFailure(result);
    if (failure) return failure;
    const readinessByTargetKey = new Map(readsReadiness && Array.isArray(result?.items)
      ? result.items.map(item => [item.targetKey, item.readiness] as const) : []);
    return {
      ok: true,
      result: normalizeResolvedOptions(result).flatMap<InputOption>(option => {
        const value = tryNormalizeExecutionBackendOptionValue(option.value);
        if (!value) return [];
        // The inventory has already given the reason this Agent cannot perform the requested work.
        if (backgroundRunWorkspaceWrites === 'deny' && option.disabled && option.description) return [{ ...option, value }];
        const readiness = readinessByTargetKey.get(option.value);
        if (isAgentStartReadinessBlockingV1(readiness)) {
          return [{ ...option, value, disabled: true,
            description: deps.formatAgentReadinessDescription?.(readiness) ?? RUN_AGENT_READINESS_DESCRIPTIONS[readiness] }];
        }
        // Native sign-in is advisory here. The selected credential is decided at launch.
        if (readiness === 'needsSignIn') {
          return [{ ...option, value,
            description: deps.formatAgentReadinessDescription?.(readiness) ?? RUN_AGENT_READINESS_DESCRIPTIONS[readiness] }];
        }
        return [{ ...option, value }];
      }),
    };
  }

  const needsRepositoryTranscript = optionsSourceId === REVIEW_REPOSITORY_TRANSCRIPT_ENGINES_OPTIONS_SOURCE_ID_V1;
  if (optionsSourceId === 'review.engines.available' || needsRepositoryTranscript) {
    if (!deps.reviewEnginesList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:review.engines.list' };
    // A saved-review import is never a Session's: it names the Machine whose engines can decode the document.
    const importing = actionId === REVIEW_IMPORT_ACTION_ID_V1;
    const importMachineId = importing ? readNonEmptyString(readRecord(input.machine).machineId) : undefined;
    const target = resolveReviewEngineInventoryTarget(importing
      ? { ...input, sessionId: null, ...(importMachineId ? { machineId: importMachineId } : {}) }
      : reviewActionEngineInventoryInput(input, ctx, { isActionForm: actionId !== null }), ctx, params.resolveSessionId);
    if (!target.ok) {
      return importing && target.errorCode === 'machine_not_selected'
        ? { ok: false, errorCode: 'missing_option_dependency', error: 'missing_option_dependency', details: { requiredDraftPath: 'machine' } }
        : target;
    }
    const result = await deps.reviewEnginesList({
      ...target.target,
      ...(typeof input.includeDisabled === 'boolean' ? { includeDisabled: input.includeDisabled } : {}),
      ...(importing ? SAVED_REVIEW_DECODER_INVENTORY_OPTIONS
        : { scope: needsRepositoryTranscript ? 'repository' : params.reviewScope(input) }),
    });
    const failure = params.readFailure(result);
    if (failure) return failure;
    const options = normalizeResolvedOptions(result);
    if (importing || needsRepositoryTranscript) {
      const compatibleEngines = new Set(readReviewNarratorOptions(result)
        .filter(engine => importing ? engine.capabilities.savedReviewImport === true
          : engine.disabled !== true && engine.capabilities.sessionTranscript === true)
        .map(engine => engine.value));
      return { ok: true, result: options.filter(option =>
        compatibleEngines.has(tryNormalizeExecutionBackendOptionValue(option.value) ?? option.value)) };
    }
    if (input.fieldPath === 'narrator.engineId') {
      const engines = readReviewNarratorOptions(result);
      return { ok: true, result: options.filter((option) => resolveReviewNarratorPolicy({
        selectedEngineIds: [tryNormalizeExecutionBackendOptionValue(option.value) ?? option.value], engines,
      }).defaultNarratorEngineId !== null) };
    }
    return { ok: true, result: options };
  }

  if (optionsSourceId === SESSION_CONFIG_OPTION_IDS_SOURCE_ID || optionsSourceId === SESSION_CONFIG_OPTION_VALUES_SOURCE_ID) {
    if (!deps.sessionConfigOptionChoices) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    const sessionId = params.resolveSessionId(input, ctx);
    if (!sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
    const target = await resolveSessionControlTarget(deps, ctx, sessionId);
    if (!target.ok) return target;
    const { ok: _resolved, ...address } = target;
    const result = await deps.sessionConfigOptionChoices(address, ctx);
    const failure = params.readFailure(result);
    if (failure) return failure;
    const choices = SessionConfigOptionChoicesSchema.safeParse(result);
    if (!choices.success) return { ok: false, errorCode: 'invalid_response', error: 'invalid_response' };
    if (optionsSourceId === SESSION_CONFIG_OPTION_IDS_SOURCE_ID) {
      return { ok: true, result: choices.data.options.map(choice => ({ value: choice.id, label: choice.label })) };
    }
    if (typeof input.configId !== 'string') return { ok: true, result: [] };
    const selected = choices.data.options.find(option => option.id === input.configId);
    return { ok: true, result: [
      ...(selected?.values.map(value => ({ value: value.id, label: value.label })) ?? []),
      { value: null, label: 'Withdraw override' },
    ] };
  }

  if (optionsSourceId === SESSION_CONNECTED_SERVICE_AUTH_OPTIONS_SOURCE_ID) {
    if (!deps.sessionConnectedServicesAuthOptions) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    const sessionId = params.resolveSessionId(input, ctx);
    if (!sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
    const selectedMachine = ctx.expectedSessionMachineId ?? machineId
      ?? readNonEmptyString(readRecord(readRecord(await deps.sessionStatusGet?.({ sessionId, serverId, context: ctx })).session).machineId);
    if (!selectedMachine) return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
    const result = await deps.sessionConnectedServicesAuthOptions({ sessionId, machineId: selectedMachine, serverId }, ctx)
      .catch((error: unknown) => {
        if (isMachineRpcTimeoutError(error)) return { ok: false, errorCode: 'timeout', error: 'timeout' };
        throw error;
      });
    const failure = params.readFailure(result);
    if (failure) return failure;
    const options = SessionConnectedServiceAuthSwitchOptionsResultSchema.safeParse(result);
    if (!options.success || !options.data.ok) return { ok: false, errorCode: 'invalid_response', error: 'invalid_response' };
    return { ok: true, result: options.data.options.map(option => ({
      value: projectNativeJsonValueForTransport(option.routing), label: option.label,
    })) };
  }

  if (optionsSourceId === 'session.modes.available') {
    if (!deps.sessionModesList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.modes.list' };
    const sessionId = params.resolveSessionId(input, ctx);
    if (!sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
    const result = await deps.sessionModesList({ sessionId });
    const failure = params.readFailure(result);
    if (failure) return failure;
    return { ok: true, result: normalizeResolvedOptions(result, { allowEmptyValue: true }) };
  }

  const readInventoryProbe = (draftRuntimeDescriptor?: ReturnType<typeof readSpawnDraftCloudModelDescriptor>) => AgentInventoryProbeInputSchema.safeParse({
    ...(draftRuntimeDescriptor ? { runtimeDescriptorV1: draftRuntimeDescriptor } : {}),
    ...readRecord(input.probe),
    ...(directory ? { cwd: directory } : {}),
    ...(hasOwn(input, 'profileId') && input.profileId != null ? { profileId: input.profileId } : {}),
    ...(hasOwn(input, 'connectedServices') && input.connectedServices != null ? { connectedServices: input.connectedServices } : {}),
    ...(hasOwn(input, 'runtimeDescriptorV1') && input.runtimeDescriptorV1 != null ? { runtimeDescriptorV1: input.runtimeDescriptorV1 } : {}),
  });

  if (optionsSourceId === 'agents.models.available') {
    if (!deps.agentsModelsList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:agents.models.list' };
    const selectionArgs = await buildAgentInventorySelectionArgs({ deps, actionId, input });
    if ('ok' in selectionArgs) return selectionArgs;
    // Configured model inventory is selected by definition, as on direct reads.
    // The installed routing id stays private to the host's probe adapter.
    const modelInventorySelection = actionId === 'session.spawn_new' && readRecord(input.agentTarget).definitionId !== undefined
      ? { backendTargetKey: selectionArgs.backendTargetKey } : selectionArgs;
    // Use the native producer for this exact launch context, including the selected
    // Connected Account. A generic inventory read has no such account binding.
    const explicitDescriptor = input.runtimeDescriptorV1 ?? readRecord(input.probe).runtimeDescriptorV1;
    const probe = readInventoryProbe(actionId !== null && isSessionSpawnNewActionIdV1(actionId) && explicitDescriptor === undefined
      ? readSpawnDraftCloudModelDescriptor(input) : undefined);
    if (!probe.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    const limit = typeof input.limit === 'number' && !(ctx.surface === 'voice' && params.includeSpawnModelCatalog && params.query?.query?.trim())
      ? input.limit : undefined;
    const inventory = await deps.agentsModelsList({
      ...modelInventorySelection,
      ...(machineId === undefined ? {} : { machineId }),
      ...(serverId === undefined ? {} : { serverId }),
      ...(params.includeSpawnModelCatalog ? { includeProviderProjection: true as const } : {}),
      ...(machineId ? { probe: probe.data } : {}),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    }, ctx);
    const result = projectAgentModelInventoryLimit(inventory, limit);
    const failure = params.readFailure(result);
    if (failure) return failure;
    const connectedAccountSelected = Object.values(probe.data.connectedServices?.bindingsByServiceId ?? {})
      .some(selection => selection.source === 'connected');
    const observation = connectedAccountSelected
      ? AgentModelsProbeObservationSchema.safeParse(readRecord(result).probeObservation).data : undefined;
    const options = connectedAccountSelected && !isProviderSourceModelCatalogConfidenceUsable(getConnectedAccountModelObservationConfidence(observation?.source))
      ? [] : normalizeResolvedOptions(result, { includeModelRank: params.includeSpawnModelCatalog && ctx.surface !== 'voice' });
    if (!params.includeSpawnModelCatalog) return { ok: true, result: options };
    const projection = DaemonProviderModelProjectionResponseV1Schema.safeParse(readRecord(result).providerProjection);
    const providerProjection = projection.success && projection.data.status === 'success' ? projection.data : null;
    if (ctx.surface === 'voice') {
      const providerOptions = providerProjection?.groups.flatMap(group => group.rows
        .filter(row => row.visibility === 'visible')
        .map(row => ({ value: row.ref, label: row.descriptor.name, description: group.connectionName }))) ?? [];
      const ordinaryOptions = [...options, ...providerOptions];
      // The Team catalog belongs to the admitted Home. Never query it for a
      // Machine with the same local id on another Home.
      if (!machineId || !selectionArgs.backendTargetKey || !deps.machinePluginProjectionRead || !deps.homeDomainAction
        || (serverId && ctx.serverId && !sameHome(serverId, ctx.serverId))) {
        return { ok: true, result: ordinaryOptions };
      }
      const teamOptions = await resolveTeamCredentialModelOptionsV1({ deps, ctx, actionId,
        machineId, agentTargetKey: selectionArgs.backendTargetKey,
        executeOwnerAction: params.executeOwnerAction, readFailure: params.readFailure })
        .catch((error: unknown): ActionExecuteFailure => ({ ok: false, ...normalizeActionExecutorThrownError(error, 'action.options.resolve') }));
      if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      if (teamOptions.ok) return {
        ok: true, result: [...ordinaryOptions, ...teamOptions.result],
        ...(teamOptions.teamCatalogFailureCause ? { teamCatalogFailureCause: teamOptions.teamCatalogFailureCause } : {}),
      };
      if (teamOptions.errorCode === 'cancelled' || (providerOptions.length === 0 && !options.some(option => !option.disabled))) {
        return teamOptions;
      }
      return { ok: true, result: ordinaryOptions, teamCatalogFailureCause: projectActionFailureCauseV1(teamOptions) };
    }
    return {
      ok: true,
      result: options.map(({ searchRank, ...option }) => option),
      modelCatalog: {
        nativeModels: options.map(({ value, label, description, searchRank }) => ({
          value, label,
          ...(description === undefined ? {} : { description }),
          ...(searchRank === undefined ? {} : { searchRank }),
        })),
        providerProjection,
      },
    };
  }

  if (optionsSourceId === 'teams.credential_models.available') {
    const selectionArgs = await buildAgentInventorySelectionArgs({ deps, actionId, input });
    if ('ok' in selectionArgs) return selectionArgs;
    const runMachineDemand = actionId ? findActionSpec(actionId)?.machineRuntimeDemandForInput : undefined;
    return await resolveTeamCredentialModelOptionsV1({ deps, ctx, actionId,
      machineId: runMachineDemand ? readRunOptionsMachineId(params.input, ctx, runMachineDemand) : machineId ?? ctx.defaultSessionMachineId ?? undefined,
      agentTargetKey: selectionArgs.backendTargetKey,
      executeOwnerAction: params.executeOwnerAction, readFailure: params.readFailure });
  }

  if (optionsSourceId === 'agents.session_modes.available') {
    if (!deps.agentsSessionModesList) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:agents.session_modes.list' };
    }
    const selectionArgs = await buildAgentInventorySelectionArgs({ deps, actionId, input });
    if ('ok' in selectionArgs) return selectionArgs;
    const result = await deps.agentsSessionModesList({
      ...selectionArgs,
      ...(machineId === undefined ? {} : { machineId }),
      ...(serverId === undefined ? {} : { serverId }),
      ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
    }, ctx);
    const failure = params.readFailure(result);
    if (failure) return failure;
    return { ok: true, result: normalizeResolvedOptions(result) };
  }

  if (optionsSourceId === 'agents.config_options.available') {
    if (!deps.agentsConfigOptionsList) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:agents.config_options.list' };
    }
    const selectionArgs = await buildAgentInventorySelectionArgs({ deps, actionId, input });
    if ('ok' in selectionArgs) return selectionArgs;
    const probe = readInventoryProbe();
    if (!probe.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    const result = await deps.agentsConfigOptionsList({
      ...selectionArgs,
      ...(machineId === undefined ? {} : { machineId }),
      ...(serverId === undefined ? {} : { serverId }),
      ...(modelId === undefined ? {} : { modelId }),
      ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
      ...(machineId ? { probe: probe.data } : {}),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    }, ctx);
    const failure = params.readFailure(result);
    if (failure) return failure;
    return { ok: true, result: normalizeResolvedOptions(result) };
  }

  if (optionsSourceId === 'sessions.spawn.paths.recent') {
    if (!deps.pathsListRecent) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:paths.list_recent' };
    const result = await deps.pathsListRecent({
      ...(machineId === undefined ? {} : { machineId }),
      ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
    });
    const failure = params.readFailure(result);
    if (failure) return failure;
    const pathRows = readRecordListProperty(result, 'items');
    const pathOptions = pathRows.flatMap((item) => {
      const intent = SessionDirectoryIntentV1Schema.safeParse({ kind: 'path', path: item.path });
      if (!intent.success) return [];
      const value = JSON.stringify(intent.data);
      const label = typeof item.label === 'string' ? item.label : String(item.path);
      return [{ value, label }];
    });
    return { ok: true, result: [
      { value: JSON.stringify(SessionDirectoryIntentV1Schema.parse({ kind: 'managed' })), label: 'No folder' },
      ...pathOptions,
    ] };
  }

  if (optionsSourceId === 'sessions.spawn.machines.available') {
    if (!deps.machinesList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:machines.list' };
    const voice = ctx.surface === 'voice';
    const result = await deps.machinesList({
      ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
      // A form's Machine picker reads the Home inventory with its told-apart names and presence, like the typed Machine input.
      ...(voice ? {} : { purpose: 'input' as const }),
    }, ctx);
    const failure = params.readFailure(result);
    if (failure) return failure;
    if (voice) return { ok: true, result: normalizeResolvedOptions(result) };
    return { ok: true, result: readMachineChoices(result, (machine) => {
      const machineId = readNonEmptyString(machine.machineId) ?? readNonEmptyString(machine.id);
      return machineId ? { value: machineId, label: readNonEmptyString(machine.label) ?? machineId } : null;
    }) ?? [] };
  }

  if (optionsSourceId === 'sessions.spawn.servers.available') {
    if (!deps.serversList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:servers.list' };
    const result = await deps.serversList({
      ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
    });
    const failure = params.readFailure(result);
    if (failure) return failure;
    return { ok: true, result: normalizeResolvedOptions(result) };
  }

  if (optionsSourceId === 'sessions.spawn.profiles.available') {
    if (!deps.spawnProfilesList) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.spawn.profiles.list' };
    }
    const selectionArgs = await buildAgentInventorySelectionArgs({
      deps,
      actionId,
      input,
      agentScope: 'optional',
    });
    if ('ok' in selectionArgs) return selectionArgs;
    const result = await deps.spawnProfilesList({
      ...selectionArgs,
      ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
    });
    const failure = params.readFailure(result);
    if (failure) return failure;
    return { ok: true, result: normalizeResolvedOptions(result) };
  }

  if (optionsSourceId === 'sessions.spawn.connected_services.available') {
    if (!deps.spawnConnectedServicesList) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.spawn.connected_services.list' };
    }
    const selectionArgs = await buildAgentInventorySelectionArgs({ deps, actionId, input });
    if ('ok' in selectionArgs) return selectionArgs;
    const result = await deps.spawnConnectedServicesList({
      ...selectionArgs,
      ...(machineId ? { machineId } : {}),
      ...(serverId ? { serverId } : {}),
      ...(typeof input.includeUnavailable === 'boolean' ? { includeUnavailable: input.includeUnavailable } : {}),
    }, ctx);
    const failure = params.readFailure(result);
    if (failure) return failure;
    return { ok: true, result: normalizeResolvedOptions(result) };
  }

  if (optionsSourceId === 'sessions.spawn.capabilities.preview') {
    const selectionArgs = await buildAgentInventorySelectionArgs({ deps, actionId, input });
    if ('ok' in selectionArgs) return selectionArgs;
    const selection = SessionCapabilitySelectionAuthoringV1Schema.safeParse(input.capabilitySelection === undefined ? {} : input.capabilitySelection);
    if (!selectionArgs.agentId || !machineId || !selection.success) {
      return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    }
    // Preview owns Profile seed admission and the Machine projection. Options
    // replace the whole field, so the draft item writer preserves other choices.
    const { createActionExecutor } = await import('../actions/actionExecutor.js');
    const result = await settleOptionRead(createActionExecutor(deps).execute('sessions.spawn.capabilities.preview', {
      machineId,
      agentId: selectionArgs.agentId,
      ...(directory ? { directory } : {}),
      ...(hasOwn(input, 'profileId') ? { profileId: input.profileId } : {}),
      ...(hasOwn(input, 'capabilitySelection') ? { capabilitySelection: selection.data } : {}),
    }, serverId ? { ...ctx, serverId } : ctx));
    if (!result.ok) return result;
    const preview = SpawnCapabilitiesPreviewOutputV1Schema.parse(result.result);
    if (!preview.ok) return { ok: false, errorCode: preview.reason, error: preview.reason };
    return { ok: true, result: [...preview.mcp.items, ...preview.skills.items].map(item => ({
      value: setSessionCapabilitySelectionItemV1(selection.data, item.kind, item.id, 'on'),
      label: item.title ?? item.name,
      ...(item.selectable ? {} : { disabled: true }),
    })) };
  }

  if (optionsSourceId === 'sessions.spawn.mcp_servers.preview') {
    if (!deps.spawnMcpServersPreview) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.spawn.mcp_servers.preview' };
    }
    const selectionArgs = await buildAgentInventorySelectionArgs({ deps, actionId, input });
    if ('ok' in selectionArgs) return selectionArgs;
    const result = await deps.spawnMcpServersPreview({
      ...selectionArgs,
      ...(machineId === undefined ? {} : { machineId }),
      ...(directory ? { directory } : {}),
      ...(actionId === 'session.spawn_new'
        ? (hasOwn(input, 'capabilitySelection') ? { selection: readCapabilitySelectionCarrierV1(input)?.mcp } : {})
        : (hasOwn(input, 'selection') ? { selection: input.selection } : {})),
      ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
    }, ctx);
    const failure = params.readFailure(result);
    if (failure) return failure;
    return { ok: true, result: normalizeResolvedOptions(result) };
  }

  return { ok: false, errorCode: 'options_source_not_supported', error: 'options_source_not_supported' };
}

function modelWords(text: string): readonly string[] {
  // Keep version components distinct. Only alphabetic words can match approximately.
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}]+|\p{N}+/gu) ?? [];
}

function oneLetterApart(left: string, right: string): boolean {
  if (!/^\p{L}+$/u.test(left) || !/^\p{L}+$/u.test(right)) return false;
  if (left.length > right.length) return oneLetterApart(right, left);
  if (right.length - left.length > 1) return false;
  let mismatch = 0;
  while (mismatch < left.length && left[mismatch] === right[mismatch]) mismatch++;
  if (mismatch === left.length) return right.length === left.length + 1;
  return left.slice(mismatch + (left.length === right.length ? 1 : 0)) === right.slice(mismatch + 1);
}

function modelIdOf(option: InputOption): unknown {
  return typeof option.value === 'string' ? option.value : readRecord(option.value).modelId;
}

function modelSourceWord(option: InputOption): 'Native' | 'Personal' | 'Team' {
  const ref = readRecord(option.value);
  if (ref.source === 'team_resource') return 'Team';
  return typeof ref.providerConnectionId === 'string' ? 'Personal' : 'Native';
}

function indexSpokenModelLabels(options: readonly InputOption[]) {
  const keyOf = (text: string) => modelWords(text).join(' ');
  const sources = new Map<string, Set<string>>();
  const matches = new Map<string, Set<InputOption>>();
  const labels = new Map<string, string>();
  const addMatch = (key: string, option: InputOption) => {
    if (!key) return;
    const group = matches.get(key) ?? new Set<InputOption>();
    group.add(option);
    matches.set(key, group);
  };
  for (const option of options) {
    if (option.disabled) continue;
    const key = keyOf(option.label);
    const group = sources.get(key) ?? new Set<string>();
    group.add(modelSourceWord(option));
    sources.set(key, group);
    addMatch(key, option);
    const id = modelIdOf(option);
    if (typeof id === 'string') addMatch(keyOf(id), option);
  }
  for (const option of options) {
    if (option.disabled) continue;
    const key = keyOf(option.label);
    if (!key) continue;
    const label = (sources.get(key)?.size ?? 0) > 1 ? `${option.label} ${modelSourceWord(option)}` : option.label;
    const spokenKey = keyOf(label);
    addMatch(spokenKey, option);
    if (!labels.has(spokenKey)) labels.set(spokenKey, label);
  }
  return { matches, labels };
}

/** Speakable choices use the same exact-match index as a subsequent spoken retry. */
export function projectSpokenSpawnModelChoices(options: readonly InputOption[]): readonly Readonly<{
  label: string;
  needsModelPicker?: true;
}>[] {
  const { matches, labels } = indexSpokenModelLabels(options);
  return Array.from(labels, ([key, label]) => (matches.get(key)?.size ?? 0) > 1
    ? { label, needsModelPicker: true }
    : { label });
}

export function matchSpokenSpawnModelOptions(options: readonly InputOption[], query: string): readonly InputOption[] {
  const requested = modelWords(query);
  if (requested.length === 0) return [];
  const exact = indexSpokenModelLabels(options).matches.get(requested.join(' '));
  if (exact) return [...exact];
  const numericWord = /^\p{N}/u;
  const startsWithVersion = numericWord.test(requested[0] ?? '');
  const endsWithVersion = numericWord.test(requested[requested.length - 1] ?? '');
  const levels: InputOption[][] = [[], []];
  for (const option of options) {
    if (option.disabled) continue;
    const id = modelIdOf(option);
    const names = [option.label, ...(typeof id === 'string' ? [id] : [])];
    let best = levels.length;
    for (const name of names) {
      const words = modelWords(name);
      for (let start = 0; start <= words.length - requested.length; start++) {
        // Numeric runs inside the request are bounded by its words. At the
        // edges, require the whole run so a partial version cannot match.
        if (startsWithVersion && numericWord.test(words[start - 1] ?? '')) continue;
        if (endsWithVersion && numericWord.test(words[start + requested.length] ?? '')) continue;
        const mismatches = requested.flatMap((word, index) => {
          const candidate = words[start + index];
          return candidate === undefined || word === candidate ? [] : [{ word, candidate }];
        });
        if (mismatches.length === 0) {
          best = 0;
        } else if (mismatches.length === 1 && oneLetterApart(mismatches[0].word, mismatches[0].candidate)) {
          best = Math.min(best, 1);
        }
      }
    }
    levels[best]?.push(option);
  }
  // Return all equally ranked choices, even if a caller asks for limit 1.
  // A single result must never hide an equally plausible credential or model.
  return levels.find(matches => matches.length > 0) ?? [];
}
