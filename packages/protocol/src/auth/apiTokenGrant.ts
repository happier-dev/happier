import { DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1 } from './apiTokenActionIdsV1.js';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, ApiTokenSessionPresetAcquisitionV1Schema, ApiTokenSessionSpawnAdmissionV1Schema,
  readApiTokenDeployChoiceV1, withCurrentApiTokenDeployChoiceV1,
  readApiTokenGrantAvailabilityV1, hasApiTokenUsageAppCallsScopeV1,
  isApiTokenGrantCreationMachineCoveredV1, isApiTokenGrantTargetMemberV1, isApiTokenPlacementWithinTargetsV1, type ApiTokenGrantV1, type ApiTokenSessionSpawnAdmissionV1 } from './apiTokenGrantSchemaV1.js';
export * from './apiTokenGrantSchemaV1.js';
import { API_TOKEN_ENVIRONMENT_ACTION_IDS_V1, API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1, API_TOKEN_OTHER_COMPUTER_FIELDS_V1, API_TOKEN_DISCOVERY_ACTION_IDS_V1, API_TOKEN_APPROVAL_OBSERVATION_ACTION_IDS_V1, API_TOKEN_PRODUCT_CATALOG_ACTION_IDS_V1, MEMORY_SEARCH_ACTION_ID_V1 } from './apiTokenActionIdsV1.js';
export { API_TOKEN_CI_DEPLOY_ACTION_IDS_V1, API_TOKEN_ENVIRONMENT_ACTION_IDS_V1, API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1 } from './apiTokenActionIdsV1.js';
import type { ApiTokenGrantDenialReasonV1 } from './apiTokenGrantDenialReasonV1.js';
export { ApiTokenGrantDenialReasonV1Schema, type ApiTokenGrantDenialReasonV1 } from './apiTokenGrantDenialReasonV1.js';
import type { CallerInputConstraintsV1 } from './callerInputConstraintsV1.js';
export { CallerInputConstraintsV1Schema, type CallerInputConstraintsV1 } from './callerInputConstraintsV1.js';
import { ACTION_ID_FAMILIES_V1, ACTION_INVOKE_ACTION_ID_V1, DECISION_ACTION_IDS, MACHINE_LIST_ACTION_ID_V1, SESSION_LIST_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_STATUS_GET_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1, WORKSPACE_SYNC_CONFLICT_INSPECT_ACTION_ID_V1, isCommunityIndexPublisherActionIdV1, isSessionListActionId, type ActionIdFamilyV1 } from '../actions/actionIds.js';
import type { ActionSurfaceKey } from '../actions/actionSettings.js';
import { INBOX_GET_ACTION_ID_V1 } from '../actions/appShellActionIdsV1.js';
import { PROJECT_WORKER_COPY_RETIRE_ACTION_ID_V1 } from '../actions/specs/projectWorkersActionIdsV1.js';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '../actions/workflowTriggerActionIds.js';
import type { AccountApiTokenApprovalProfileUpdateV1 } from './accountApiTokens.js';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '../actions/approvalProfileIdV1.js';
import { projectApprovalProfileCredentialRulesV1, restrictApprovalProfileCredentialRulesV1 } from '../actions/approvalProfileArtifactV1.js';
import type { ExternalActionTargetV1 } from '../actions/externalActionApi.js';
import { AgentExecutionTargetV1Schema } from '../agents/executionTargetV1.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import type { SessionModelRefV2 } from '../providers/selection/v2.js';
import { isNativeAutomaticModelSelectionInputV1, type ProviderBoundModelRef } from '../providers/selection/v1.js';
import type { SocketRpcSessionWriteAuthorityV1 } from '../rpc/index.js';
import { SessionDirectoryIntentV1Schema } from '../sessions/creation/sessionDirectoryIntentV1.js';
import { SessionExecutionTargetV1Schema } from '../sessions/creation/sessionExecutionTargetV1.js';
import { SessionOrganizationPlacementV1Schema, SessionSectionPlacementV1Schema, type SessionOrganizationPlacementV1 } from '../sessions/creation/sessionSpawnNewResultV1.js';
import type { SessionPermissionMode } from '../sessions/metadata/sessionPermissionModes.js';
import { parseAgentPermissionIntentV1Alias, type AgentPermissionIntentV1 } from '../runtime/permissionIntentV1.js';
import { parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { SessionSpawnNewTargetedAuthoringInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import { CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION } from '../connect/configurationActionIdsV1.js';
import { ConnectedServiceBindingsV2Schema, type ConnectedServiceBindingsV2 } from '../connect/connectedServiceBindings.js';
import { DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, DEPLOYMENT_TEARDOWN_ACTION_ID_V1, isDeploymentActionIdV1 } from '../deployments/deploymentActionIdsV1.js';
import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, isBotTemplateCopyOrUpdateActionIdV1 } from '../bots/templates/botTemplateActionIdsV1.js';
import type { ActionExecutionPlacement } from '../actions/metadata.js';
import { readLoadedActionSpecLookup } from '../actions/lazyActionSpecValue.js';
import { isSessionStateFieldActionId } from '../actions/sessionStateFieldActions.js';
import { isWidgetSessionBoardRootActionIdV1 } from '../widgets/instanceIdsV1.js';
import type { ManagedAcquireInputV1 } from '../machines/managed/actionsV1.js';
import type { UsageQueryBatchInput } from '../inputs/usageQuery.js';
import { isManagedComputerActionIdV1 } from '../machines/managed/actionIdsV1.js';
import { usageAppCallsSourceId } from '../usage/usageVocabularyV1.js';
import { isUsagePrivateRecapActionIdV1, USAGE_EXPORT_ACTION_ID_V1, USAGE_PRICE_ACTION_IDS, USAGE_QUERY_ACTION_ID_V1 } from '../usage/usageActionIdsV1.js';
import { getBuiltInApprovalProfileV1, resolveApprovalProfileActionDefaultV1, type ReadableApprovalProfileV1 } from '../actions/approvalProfiles.js';
import { isActionAllowedByProfileDefaultV1, type ReadOnlyActionDefinitionV1 } from '../actions/actionReadOnlyProfile.js';
import type { z } from 'zod/mini';

export function projectApiTokenSessionSpawnAdmissionV1(input: unknown,
  options: Readonly<{ managedPresetAcquisition?: ManagedAcquireInputV1 }> = {}): ApiTokenSessionSpawnAdmissionV1 {
  const canonical = SessionSpawnNewTargetedAuthoringInputV2Schema.parse(input);
  const captured = options.managedPresetAcquisition;
  const controller = captured && 'controller' in captured ? captured.controller : undefined;
  const acquisition = captured ? ApiTokenSessionPresetAcquisitionV1Schema.parse({ selection: captured.selection,
    ...(controller ? { controller } : { madeBy: 'home' }) }) : undefined;
  if (acquisition && (canonical.sessionPlacement?.kind !== 'preset'
    || canonical.sessionPlacement.homeId !== acquisition.selection.homeId
    || canonical.sessionPlacement.presetId !== acquisition.selection.id
    || canonical.executionTarget.serverId !== acquisition.selection.homeId
    || controller && canonical.executionTarget.machineId !== controller.machineId)) {
    throw new Error('Session preset acquisition does not match its placement and execution target');
  }
  return ApiTokenSessionSpawnAdmissionV1Schema.parse({
    executionTarget: canonical.executionTarget,
    ...(canonical.directory !== undefined ? { directory: canonical.directory } : {}),
    ...(acquisition ? { managedPresetAcquisition: acquisition } : {}),
    ...(canonical.agentTarget !== undefined ? { agentTarget: canonical.agentTarget } : {}),
    ...(canonical.organizationPlacement !== undefined ? { organizationPlacement: canonical.organizationPlacement } : {}),
    ...(canonical.modelSelection !== undefined ? { modelSelection: canonical.modelSelection } : {}),
    ...(canonical.permissionMode !== undefined ? { permissionMode: canonical.permissionMode } : {}),
    ...(canonical.connectedServices !== undefined ? { connectedServices: canonical.connectedServices } : {}),
    ...(canonical.machineSetupPlanInput !== undefined ? { machineSetupRequested: true } : {}),
  });
}

/** The existing grant owns the saved choice; Environment content never invalidates it. */
export function resolveApiTokenDeploymentGrantV1(grant: ApiTokenGrantV1,
  deployment?: Readonly<{ environmentId: string; deployApproval?: 'automatic' | 'ask' }> | null): ApiTokenGrantV1 {
  if (deployment === undefined) return grant;
  if (readApiTokenDeployChoiceV1(grant) === null
    || deployment !== null && grant.targets !== null && !grant.targets.environments?.includes(deployment.environmentId)) {
    throw Object.assign(new Error('credential_scope_denied'), { code: 'credential_scope_denied' });
  }
  const { deployApproval: _previous, ...base } = grant;
  return deployment?.deployApproval === 'automatic' ? { ...base, deployApproval: 'automatic' } : base;
}
/** Restrict an app server to answering version questions for its one Environment. */
export function buildApiTokenDeploymentVersionAnswerGrantV1(environmentId: string): ApiTokenGrantV1 {
  return ApiTokenGrantV1Schema.parse({
    ...API_TOKEN_FULL_GRANT_V1,
    actions: { ids: [DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1], families: [] },
    targets: { environments: [environmentId], sessions: [], machines: [] },
  });
}

export function isApiTokenDeploymentVersionAnswerGrantV1(grant: ApiTokenGrantV1): grant is ApiTokenGrantV1 & {
  targets: { environments: [string] };
} {
  const { actions, targets } = grant;
  return !grant.approve && grant.create === null && grant.oauth === undefined && grant.approvalProfile === undefined
    && actions !== null && actions.ids.length === 1 && actions.ids[0] === DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1
    && actions.families.length === 0 && targets !== null && targets.environments?.length === 1
    && targets.sessions.length === 0 && targets.machines.length === 0;
}

function projectSavedApiTokenApprovalProfile(
  { id: profileId, profile, revision: profileRevision }: Pick<ReadableApprovalProfileV1, 'id' | 'profile' | 'revision'>,
) {
  return { approvalProfile: { profileId, profileRevision }, ...projectApprovalProfileCredentialRulesV1(profile) };
}

/** Trusted Account clients attach the selected policy to the exact approved Artifact revision. */
export function materializeApiTokenApprovalProfileGrantV1(
  grant: ApiTokenGrantV1,
  profile: Pick<ReadableApprovalProfileV1, 'id' | 'profile' | 'revision'>,
): ApiTokenGrantV1 {
  const { approvalProfileUpdating: _updating, approvalProfileUnavailable: _unavailable, actionPolicy: _oldRows, ...base } = grant;
  return withCurrentApiTokenDeployChoiceV1({ ...base, ...projectSavedApiTokenApprovalProfile(profile) });
}

/** Use the same rule projection for a saved profile and automatic reapplication after a save. */
export function prepareApiTokenApprovalProfileUpdateV1(
  kind: AccountApiTokenApprovalProfileUpdateV1['kind'],
  profileId: string,
  profile?: ReadableApprovalProfileV1,
): Readonly<{ ok: true; update: AccountApiTokenApprovalProfileUpdateV1 }>
  | Readonly<{ ok: false; errorCode: 'approval_profile_unavailable' | 'approval_profile_not_owner_exclusive'; error: string }> {
  if (profileId === READ_ONLY_APPROVAL_PROFILE_ID) {
    return { ok: true, update: { kind, binding: { profileId }, actions: null } };
  }
  if (!profile || profile.id !== profileId) {
    return { ok: false, errorCode: 'approval_profile_unavailable', error: 'approval_profile_unavailable' };
  }
  if (profile.access !== 'owner') {
    return { ok: false, errorCode: 'approval_profile_not_owner_exclusive', error: 'approval_profile_not_owner_exclusive' };
  }
  const { approvalProfile: binding, ...rules } = projectSavedApiTokenApprovalProfile(profile);
  return { ok: true, update: { kind, binding, ...rules } };
}

function withoutRemoteAssistantProfileProofRulesV2(oauth: NonNullable<ApiTokenGrantV1['oauth']>) {
  const { profileProofRules: _previous, ...connection } = oauth;
  return connection;
}

/** The profile's rules replace the key's own, end whatever stopped it, and keep its other restrictions. */
export function applyApiTokenApprovalProfileUpdateV1(stored: ApiTokenGrantV1, update: AccountApiTokenApprovalProfileUpdateV1): ApiTokenGrantV1 {
  const { approvalProfileUpdating: _updating, approvalProfileUnavailable: _unavailable, actionPolicy: _oldPolicy, oauth, ...base } = stored;
  const connection = oauth && withoutRemoteAssistantProfileProofRulesV2(oauth);
  return withCurrentApiTokenDeployChoiceV1({
    ...base, ...(connection ? { oauth: connection } : {}),
    approvalProfile: update.binding, actions: update.actions,
    ...(update.actionPolicy === undefined ? {} : { actionPolicy: update.actionPolicy }),
  });
}

/**
 * What a key keeps when its profile's rules changed, until the owner's app applies them: its rules without what the change
 * removed. Without `next`, the change can't be read and may have removed any of them, so none stay.
 */
export function holdApiTokenGrantForProfileUpdateV1(stored: ApiTokenGrantV1,
  next: ReturnType<typeof projectApprovalProfileCredentialRulesV1> | null): ApiTokenGrantV1 {
  const { approvalProfile: binding, actions, actionPolicy, oauth, deployApproval } = stored;
  if (!binding) return stored;
  const rules = next ? restrictApprovalProfileCredentialRulesV1({ actions, actionPolicy }, next) : { actions: { families: [], ids: [] } };
  const held = applyApiTokenApprovalProfileUpdateV1(stored, { kind: 'retry', binding, ...rules });
  return { ...held, approvalProfileUpdating: true, ...(oauth?.encryptedContentProof ? { oauth: { ...oauth,
    profileProofRules: oauth.profileProofRules ?? { actions, ...(actionPolicy ? { actionPolicy } : {}), ...(deployApproval ? { deployApproval } : {}) },
  } } : {}) };
}

/** What the token's owner may sign: an approval profile's rules come from the profile they open, never from the token's row on the Home. */
export async function resolveOwnApiTokenGrantV1(
  grant: ApiTokenGrantV1,
  openProfile: (profileId: string) => Promise<Extract<ReturnType<typeof prepareApiTokenApprovalProfileUpdateV1>, { ok: true }> | Readonly<{ ok: false }>>,
): Promise<ApiTokenGrantV1 | null> {
  if (!grant.approvalProfile) return grant;
  const opened = await openProfile(grant.approvalProfile.profileId);
  return opened.ok ? applyApiTokenApprovalProfileUpdateV1(grant, opened.update) : null;
}

const modelKey = (ref: ProviderBoundModelRef) => JSON.stringify([ref.agentTargetKey, ref.providerConnectionId, ref.modelId]);

/** Applies the admitted credential's Environment scope before any usage operands are read. */
export function projectApiTokenUsageQueryV1(
  grant: ApiTokenGrantV1 | undefined,
  input: UsageQueryBatchInput,
  recapSourceSelection?: readonly string[],
) {
  const environments = grant?.targets?.environments;
  if (!environments?.length) return { ok: true, input } as const;

  const allowedSources = new Set(environments.map(usageAppCallsSourceId));
  const queries = input.queries.flatMap(query => {
    // An Account-wide recap ignores page source filters. A scoped token still
    // needs its explicit selection checked against the grant before any read.
    const requested = recapSourceSelection ?? query.sources;
    const sources = requested.length ? requested.filter(source => allowedSources.has(source)) : [...allowedSources];
    if (!sources.length) return [];
    // Project the requested evidence as well as the sources. Aggregation can
    // derive Work and Activity sections even without a private source read.
    return [{ ...query, sources, includeQuota: false, includeQuotaHistory: false, includeQuotaExactHistory: false,
      includeWorkEvidence: false, includeSessionEvidence: false, includeTranscriptEvidence: false,
      includeCoach: false, includeActivity: false, includeMessageStats: false }];
  });
  return queries.length ? { ok: true, input: { queries } } as const : {
    ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied',
    details: { reason: 'environment_not_granted' satisfies ApiTokenGrantDenialReasonV1 },
  } as const;
}

const DISCOVERY_IDS: ReadonlySet<string> = new Set(API_TOKEN_DISCOVERY_ACTION_IDS_V1);

/**
 * Actions every key holds by other means, never chosen one by one: discovery, the plugin-Action gate (implied by the
 * plugin Actions chosen), and deciding or watching approvals (the Approve setting).
 */
export function isApiTokenGrantImplicitActionV1(actionId: string): boolean {
  return DISCOVERY_IDS.has(actionId) || APPROVAL_OBSERVATION_IDS.has(actionId) || actionId === ACTION_INVOKE_ACTION_ID_V1
    || (DECISION_ACTION_IDS as readonly string[]).includes(actionId);
}
/** The Inbox answers the person and their own Agents, never a token, whatever its grant names. */
export function isActionWithheldFromApiTokensV1(actionId: string): boolean {
  return actionId === INBOX_GET_ACTION_ID_V1;
}
const APPROVAL_OBSERVATION_IDS: ReadonlySet<string> = new Set(API_TOKEN_APPROVAL_OBSERVATION_ACTION_IDS_V1);
function actionGranted(grant: ApiTokenGrantV1, actionId: string, contributedQualifiedId?: string,
  contributedActionAdmission?: 'pre_open', contributedDefinition?: ReadOnlyActionDefinitionV1 | null,
  surface: ActionSurfaceKey | null = grant.oauth ? 'mcp' : 'api'): boolean {
  // Send includes answering agent questions; exact answer grants remain narrower.
  if (actionId === 'session.user_action.answer' && actionGranted(grant, SESSION_MESSAGE_SEND_ACTION_ID_V1, undefined, undefined, undefined, surface)) return true;
  if (DISCOVERY_IDS.has(actionId)) return true;
  if ((DECISION_ACTION_IDS as readonly string[]).includes(actionId)) return grant.approve;
  if (APPROVAL_OBSERVATION_IDS.has(actionId)) return grant.approve;
  const effectiveActionId = contributedQualifiedId ?? actionId;
  const policy = grant.actionPolicy;
  const row = policy && Object.hasOwn(policy, effectiveActionId) ? policy[effectiveActionId] : undefined;
  if (row?.enabled === false || (surface !== null && row?.disabledSurfaces?.includes(surface))) return false;
  if (grant.approvalProfile && !('profileRevision' in grant.approvalProfile)) {
    const profile = getBuiltInApprovalProfileV1(grant.approvalProfile.profileId);
    if (!profile) return false;
    const qualifiedId = actionId === ACTION_INVOKE_ACTION_ID_V1 ? contributedQualifiedId
      : parseQualifiedPluginActionId(actionId) !== null ? actionId : undefined;
    if (actionId === ACTION_INVOKE_ACTION_ID_V1 || qualifiedId !== undefined) {
      if (contributedActionAdmission === 'pre_open') return true;
      return qualifiedId !== undefined && contributedDefinition?.id === qualifiedId
        && isActionAllowedByProfileDefaultV1(resolveApprovalProfileActionDefaultV1(profile), qualifiedId, contributedDefinition);
    }
    return isActionAllowedByProfileDefaultV1(resolveApprovalProfileActionDefaultV1(profile), actionId);
  }
  if (actionId === ACTION_INVOKE_ACTION_ID_V1) {
    if (grant.actions === null) return contributedQualifiedId !== undefined || contributedActionAdmission === 'pre_open';
    if (contributedQualifiedId !== undefined) return !!grant.actions?.ids.includes(contributedQualifiedId);
    return contributedActionAdmission === 'pre_open'
      && grant.actions?.ids.some((id) => parseQualifiedPluginActionId(id) !== null) === true;
  }
  return grant.actions === null || grant.actions.ids.includes(actionId)
    || grant.actions.families.some((family) => (ACTION_ID_FAMILIES_V1[family] as readonly string[]).includes(actionId));
}

/** Whether the grant lets a token call this Action at all (operand restrictions are checked separately). */
export function isApiTokenGrantActionAllowedV1(grant: ApiTokenGrantV1, actionId: string, contributedQualifiedId?: string,
  contributedDefinition?: ReadOnlyActionDefinitionV1 | null, surface?: ActionSurfaceKey): boolean {
  return !isActionWithheldFromApiTokensV1(actionId) && actionGranted(grant, actionId, contributedQualifiedId, undefined, contributedDefinition, surface);
}

/** A verified grant with no Transcript Action can request only content-free Status on an exact Session. */
export function readApiTokenKeylessSessionStatusTargetV1(input: Readonly<{
  actionId: string; target: ExternalActionTargetV1; grant: ApiTokenGrantV1;
}>) {
  if (input.actionId === SESSION_STATUS_GET_ACTION_ID_V1 && input.target.kind === 'session'
    && !isApiTokenGrantActionAllowedV1(input.grant, SESSION_TRANSCRIPT_GET_ACTION_ID_V1)) return input.target;
}

function placementsEqual(a: SessionOrganizationPlacementV1, b: SessionOrganizationPlacementV1): boolean {
  if (a.folderId !== b.folderId) return false;
  const aTags = new Set(a.tagIds);
  const bTags = new Set(b.tagIds);
  return aTags.size === bTags.size && [...aTags].every((tag) => bTags.has(tag));
}

function connectedServiceBindingsEqual(
  a: ConnectedServiceBindingsV2 | undefined,
  b: ConnectedServiceBindingsV2 | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  const aIds = Object.keys(a.bindingsByServiceId);
  const bIds = Object.keys(b.bindingsByServiceId);
  return aIds.length === bIds.length && aIds.every((serviceId) => (
    Object.prototype.hasOwnProperty.call(b.bindingsByServiceId, serviceId)
    && JSON.stringify(a.bindingsByServiceId[serviceId]) === JSON.stringify(b.bindingsByServiceId[serviceId])
  ));
}

/**
 * Whether the Environment alone decides this call: always for a deploy, and for the other work in an Environment as soon
 * as the token is limited to Environments. An operation read counts when it names one. A token for a computer keeps its reach.
 */
export function isApiTokenActionDecidedByEnvironmentV1(grant: ApiTokenGrantV1, actionId: string, environmentNamed: boolean): boolean {
  if (actionId === 'deployments.deploy' || actionId === DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1) return true;
  const limited = !!grant.targets?.environments?.length;
  if (actionId === 'action.operations.get') return environmentNamed && (limited || grant.targets === null);
  return limited && API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1.some(id => id === actionId);
}

/** Whether the grant names Sessions or computers whose Sessions a list can show. */
function hasApiTokenListableSessionTargetsV1(grant: ApiTokenGrantV1): boolean {
  return !!grant.targets && grant.targets.sessions.length + grant.targets.machines.length > 0;
}

/**
 * A grant that names Sessions and no computer may open its Session list on any computer of its person: the computer only
 * opens the list, and the Home decides which Sessions are on it. A grant that names computers stays on those.
 */
export function isApiTokenSessionListOpenOnAnyMachineV1(grant: ApiTokenGrantV1, actionId: string): boolean {
  return isSessionListActionId(actionId) && hasApiTokenListableSessionTargetsV1(grant) && grant.targets?.machines.length === 0;
}

/** All transports call this owner; encrypted spawn fields are decisively rechecked by the daemon. */
export function evaluateApiTokenGrantV1(input: Readonly<{
  grant: ApiTokenGrantV1;
  actionId: string;
  surface?: ActionSurfaceKey;
  contributedQualifiedId?: string;
  contributedDefinition?: ReadOnlyActionDefinitionV1 | null;
  /** Host-only opaque ingress/currentness stage. Execution must supply the resolved identity. */
  contributedActionAdmission?: 'pre_open';
  /** Identifies which canonical owner projected the Session creation operand. */
  sessionSpawnInputKind?: 'public_api' | 'canonical_admission';
  /** Listing has no operands. Only relax a refusal when a granted operand can satisfy it. */
  discovery?: true;
  spawnInput?: unknown;
  automationId?: unknown;
  /** Host-only opaque ingress/currentness; decoded execution and the native effect recheck the operand. */
  automationAdmission?: 'pre_open';
  /** Exact Environment from admitted routing metadata or the decoded Action operand. */
  environmentId?: unknown;
  /** Host-only opaque stage; it still requires the exact granted Environment metadata. */
  environmentAdmission?: 'pre_open';
  target?: ExternalActionTargetV1 | null;
  targetMachineId?: string | null;
  /** The target `actionId` itself was admitted for, when `target` is what its reviewed child names. */
  admittedTarget?: ExternalActionTargetV1;
}>): { ok: true } | { ok: false; reason: ApiTokenGrantDenialReasonV1; deniedActionId?: string } {
  const { grant, actionId, target } = input;
  const availability = readApiTokenGrantAvailabilityV1(grant);
  if (availability) return { ok: false, reason: availability };
  if (isActionWithheldFromApiTokensV1(actionId)
    || !actionGranted(grant, actionId, input.contributedQualifiedId, input.contributedActionAdmission, input.contributedDefinition, input.surface)) {
    return { ok: false, reason: 'action_not_granted' };
  }
  // Scope Usage evidence before dispatch, including Actions that run on a
  // client. The public price catalog supplies reference data for App calls.
  if (grant.targets?.environments?.length && ACTION_ID_FAMILIES_V1.usage.some(id => id === actionId)
    && actionId !== USAGE_QUERY_ACTION_ID_V1 && actionId !== USAGE_EXPORT_ACTION_ID_V1
    && actionId !== USAGE_PRICE_ACTION_IDS.get && !isUsagePrivateRecapActionIdV1(actionId)) {
    return { ok: false, reason: 'environment_not_granted' };
  }
  const environmentNamed = 'environmentId' in input || input.environmentAdmission !== undefined;
  const decidedByEnvironment = isApiTokenActionDecidedByEnvironmentV1(grant, actionId, environmentNamed);
  if (decidedByEnvironment || environmentNamed) {
    if (input.discovery && !environmentNamed && (grant.targets === null || grant.targets.environments?.length)) {
      return { ok: false, reason: 'target_required' };
    }
    const environment = DeploymentIdentifierV1Schema.safeParse(input.environmentId);
    if (!environment.success || environment.data !== input.environmentId
      || input.environmentAdmission !== undefined && !API_TOKEN_ENVIRONMENT_ACTION_IDS_V1.some((id) => id === actionId)
      || decidedByEnvironment && (target?.kind === 'session'
        || grant.targets !== null && !grant.targets.environments?.includes(environment.data))) {
      return { ok: false, reason: 'environment_not_granted' };
    }
    if (decidedByEnvironment) {
      // CI controller placement is routing, never a Machine grant.
      // The decoded operand and originating-token operation custody are rechecked at dispatch.
      return { ok: true };
    }
    // Other Actions carry Environment metadata while retaining ordinary target admission.
  }
  if (DISCOVERY_IDS.has(actionId)) return { ok: true };
  if (actionId === 'workflow.trigger.run_now' && grant.automationIds != null
    && !(input.automationAdmission === 'pre_open' && input.automationId === undefined)
    && (typeof input.automationId !== 'string' || !grant.automationIds.includes(input.automationId))) {
    return { ok: false, reason: input.discovery && input.automationId === undefined && grant.automationIds.length > 0
      ? 'target_required' : 'automation_not_granted' };
  }
  const spawnInput = input.spawnInput;
  const creation = actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 && spawnInput && typeof spawnInput === 'object' && !Array.isArray(spawnInput)
    ? (spawnInput as Record<string, unknown>).creation : actionId === 'session.spawn_new' ? spawnInput : undefined;
  if (creation && typeof creation === 'object' && !Array.isArray(creation)
    && (creation as Record<string, unknown>).manager !== undefined
    && !resolveApiTokenSessionCapabilityCeilingV1(grant).has('submitAgentInput')) {
    return { ok: false, reason: 'action_not_granted', deniedActionId: SESSION_MESSAGE_SEND_ACTION_ID_V1 };
  }
  if (creation && typeof creation === 'object' && 'sessionPlacement' in creation
    && !isApiTokenPlacementWithinTargetsV1(grant.targets, creation.sessionPlacement)) return { ok: false, reason: 'target_not_granted' };
  if (actionId === 'session.spawn_new' && grant.create !== null) {
    const binding = grant.create;
    if (input.discovery && !target && isApiTokenGrantCreationMachineCoveredV1(grant)) {
      return { ok: false, reason: 'target_required' };
    }
    if (target?.kind !== 'machine' || target.machineId !== binding.machineId || !isApiTokenGrantCreationMachineCoveredV1(grant)) {
      return { ok: false, reason: 'create_not_granted' };
    }
    if (input.spawnInput !== undefined) {
      const raw = input.spawnInput;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'create_not_granted' };
      const fields = raw as Record<string, unknown>;
      const execution = SessionExecutionTargetV1Schema.safeParse(fields.executionTarget);
      // API projection puts Machine identity in the verified envelope target;
      // the host binds executionTarget before the strict execution-stage check.
      const projectedApiTarget = input.sessionSpawnInputKind === 'public_api'
        && fields.executionTarget === undefined;
      const agent = AgentExecutionTargetV1Schema.safeParse(fields.agentTarget);
      const directory = SessionDirectoryIntentV1Schema.safeParse(fields.directory);
      const placement = input.sessionSpawnInputKind === 'public_api'
        ? (() => {
            const publicPlacement = SessionSectionPlacementV1Schema.safeParse(fields.organizationPlacement);
            return publicPlacement.success
              ? { success: true as const, data: { folderId: publicPlacement.data.sectionId, tagIds: publicPlacement.data.tagIds } }
              : publicPlacement;
          })()
        : SessionOrganizationPlacementV1Schema.safeParse(fields.organizationPlacement);
      const hasConnectedServices = Object.prototype.hasOwnProperty.call(fields, 'connectedServices');
      const connectedServices = ConnectedServiceBindingsV2Schema.safeParse(fields.connectedServices);
      if ((!projectedApiTarget && (!execution.success || execution.data.machineId !== binding.machineId))
        || !agent.success || buildBackendTargetKeyV2(agent.data) !== binding.agentTargetKey
        || !directory.success || directory.data.kind !== 'managed'
        || !placement.success || !placementsEqual(placement.data, binding.placement)
        || (binding.connectedServices === undefined
          ? hasConnectedServices
          : !hasConnectedServices || !connectedServices.success
            || !connectedServiceBindingsEqual(connectedServices.data, binding.connectedServices))) {
        return { ok: false, reason: 'create_not_granted' };
      }
    }
    return { ok: true };
  }
  // The Home's Session listing shows a limited token only the Sessions it was given, so the list names none itself.
  if (target ? target.kind === 'machine' && isApiTokenSessionListOpenOnAnyMachineV1(grant, actionId)
    : isSessionListActionId(actionId) && hasApiTokenListableSessionTargetsV1(grant)) return { ok: true };
  if (grant.targets !== null && !target) {
    if (input.discovery) {
      // The effect check depends on the target kind, so one granted target of each kind suffices.
      const sessionId = grant.targets.sessions[0];
      const machineId = grant.targets.machines[0];
      const fitsSession = sessionId !== undefined && isApiTokenActionEffectWithinTargetV1(grant, actionId, { kind: 'session', sessionId });
      const fitsMachine = machineId !== undefined && isApiTokenActionEffectWithinTargetV1(grant, actionId, { kind: 'machine', machineId });
      if (!fitsSession && !fitsMachine) return { ok: false, reason: 'target_not_granted' };
    }
    return { ok: false, reason: 'target_required' };
  }
  if (target && grant.targets !== null && !isApiTokenActionEffectWithinTargetV1(grant, actionId, input.admittedTarget ?? target)) return { ok: false, reason: 'target_not_granted' };
  return isApiTokenGrantTargetMemberV1(grant, target, input.targetMachineId) ? { ok: true } : { ok: false, reason: 'target_not_granted' };
}

/** Whether the grant records the consent to relay encrypted content through Home. The daemon lends
 * keys only after it also verifies the person's proof (`verifyRemoteAssistantConsentProofV2`). */
export function hasApiTokenEncryptedContentConsentV1(grant: ApiTokenGrantV1): boolean {
  return grant.oauth?.encryptedContent === 'via_home';
}

/**
 * Whether a target-restricted token's Action keeps its effect inside the target it names. An Account write
 * without a server transport runs on a Machine with Account-wide effect, so it stays inside only where its Home
 * arm keys the effect to that target (derived from those arms' owner predicates; anything else fails closed).
 * An Action whose input can place it on a Machine may name that Machine: admission sees sealed input, so the
 * declared variant decides. The Machine that opens the input passes the placement it resolved.
 * Session- and Machine-placed Actions run inside their target. Decisions keep their own target membership through
 * the decision authority. Home's own routes don't look at the token's targets, so an Action with a server transport
 * is decided here like any other: a change stays inside only when it names a Session or Machine, whose membership
 * the executor checks on the opened input, or starts a saved Workflow.
 * The Machine that manages or creates another computer is only its controller, and a Machine that sends a request to
 * a Store changes nothing of its own, so neither of them holds that effect.
 * A read that names nothing answers for the whole Account, so it stays inside only where Home narrows it to the
 * grant or it runs on the named Machine. Sent to a Session, a read Home answers may have one form for that Session
 * and one for the whole Account; there, too, the opened input decides.
 */
export function isApiTokenActionEffectWithinTargetV1(grant: ApiTokenGrantV1, actionId: string, target: ExternalActionTargetV1,
  placement?: ActionExecutionPlacement, input?: unknown): boolean {
  const findSpec = readLoadedActionSpecLookup();
  // Without the loaded catalog the effect is unknown, so the target-restricted token is refused.
  if (!findSpec) return false;
  const spec = findSpec(actionId);
  if (spec && spec.sideEffectClass !== 'read' && isManagedComputerActionIdV1(actionId)) return false;
  // An open app shows and changes everything of its person, so what it is asked for has to name a Session or Machine.
  if (spec?.executionPlacement === 'client') return input === undefined ? inputNamesTarget(spec.inputSchema) : readNamedTargets(input).length > 0;
  const holdsEffect = !isCommunityIndexPublisherActionIdV1(actionId);
  if (!spec || spec.executionPlacement !== 'account'
    || (DECISION_ACTION_IDS as readonly string[]).includes(actionId)
    // Environments keep their own admission, beside any computers the grant also names.
    || spec.serverTransport && grant.targets?.environments?.length && isDeploymentActionIdV1(actionId)) return true;
  if (spec.sideEffectClass === 'read') {
    return READS_WITHIN_ANY_TARGET.has(actionId) || inputNamesSubject(spec.inputSchema, spec.invocationServerIdForInput !== undefined)
      // Environments narrow Usage to their own (`projectApiTokenUsageQueryV1`).
      || !!grant.targets?.environments?.length && ACTION_ID_FAMILIES_V1.usage.some(id => id === actionId)
      || target.kind === 'session' && !!spec.serverTransport && (input === undefined ? inputNamesTarget(spec.inputSchema) : readNamedTargets(input).length > 0)
      || holdsEffect && target.kind === 'machine' && (placement ? placement === 'machine' : !!spec.executionPlacements?.includes('machine'));
  }
  if (spec.sideEffectClass !== 'write' || spec.serverTransport) {
    if (actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID) return true;
    // An account connected on any computer belongs to the whole Account.
    if (CONNECT_ACCOUNT_ACTION_IDS.has(actionId)) return false;
    if (input === undefined ? inputNamesTarget(spec.inputSchema) : readNamedTargets(input).length > 0) return true;
  }
  return target.kind === 'session'
    ? isSessionStateFieldActionId(actionId) || isWidgetSessionBoardRootActionIdV1(actionId)
    : isBotTemplateCopyOrUpdateActionIdV1(actionId)
      || holdsEffect && (placement ? placement === 'machine'
        : spec.executionPlacements?.includes('machine') ?? spec.executionPlacementForInput !== undefined);
}

/** Reads without a subject that stay open: Home narrows both lists to the grant; the others tell nothing about the Account or follow the decision authority. */
const READS_WITHIN_ANY_TARGET: ReadonlySet<string> = new Set([SESSION_LIST_ACTION_ID_V1, MACHINE_LIST_ACTION_ID_V1,
  ...API_TOKEN_DISCOVERY_ACTION_IDS_V1, ...API_TOKEN_PRODUCT_CATALOG_ACTION_IDS_V1, ...API_TOKEN_APPROVAL_OBSERVATION_ACTION_IDS_V1]);

/** The Home or a period says how much to read, not what. */
const READ_FILTER_FIELDS: ReadonlySet<string> = new Set(['homeId', 'fromDay', 'toDay', 'monthKey', 'timeZone']);

/** Whether every form of this input must say what to read, or bring it. A choice, a number or the Home itself is only a filter. */
function inputNamesSubject(schema: z.core.$ZodType, namesHome: boolean): boolean {
  const { def } = (schema as z.core.$ZodTypes)._zod;
  const inner = (value: z.core.$ZodType) => inputNamesSubject(value, namesHome);
  switch (def.type) {
    case 'string': case 'template_literal': case 'custom': case 'record': case 'any': case 'unknown': return true;
    case 'object': return Object.entries(def.shape).some(([key, value]) => value._zod.optin !== 'optional'
      && !(namesHome && key === 'serverId') && !READ_FILTER_FIELDS.has(key) && inner(value));
    case 'union': return def.options.every(inner);
    case 'intersection': return inner(def.left) || inner(def.right);
    case 'array': return inner(def.element);
    case 'nullable': case 'readonly': case 'nonoptional': return inner(def.innerType);
    case 'pipe': return inner((def.in as z.core.$ZodTypes)._zod.def.type === 'transform' ? def.out : def.in);
    case 'lazy': return inner(def.getter());
    default: return false;
  }
}

const CONNECT_ACCOUNT_ACTION_IDS: ReadonlySet<string> = new Set(Object.values(CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION));

/** Follow and mute name their Session one level down, an Action of an Environment its computers. */
const NAMED_TARGET_PARENTS: ReadonlySet<string> = new Set(['receiver', 'source', 'scope', 'firstTargetLink', 'machines',
  'environment', 'destination', 'collector', 'placements', 'membershipMachines', 'temporaryOrigin']);

/** Without named computers the first two reach every computer of the target link, the last one the computer that syncs the folder. */
const REACHES_UNNAMED_COMPUTERS_ACTION_IDS: ReadonlySet<string> = new Set([DEPLOYMENT_TEARDOWN_ACTION_ID_V1, DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1,
  WORKSPACE_SYNC_CONFLICT_INSPECT_ACTION_ID_V1]);

/** Whether some form of this input must say which Session or Machine it changes. */
function inputNamesTarget(schema: z.core.$ZodType): boolean {
  const { def } = (schema as z.core.$ZodTypes)._zod;
  switch (def.type) {
    case 'object': return Object.entries(def.shape).some(([key, value]) => value._zod.optin !== 'optional'
      && (/^(?:sessionIds?|machineId)$/.test(key) || NAMED_TARGET_PARENTS.has(key) && inputNamesTarget(value)));
    case 'union': return def.options.some(inputNamesTarget);
    case 'intersection': return inputNamesTarget(def.left) || inputNamesTarget(def.right);
    case 'nullable': case 'readonly': case 'nonoptional': return inputNamesTarget(def.innerType);
    case 'pipe': return inputNamesTarget((def.in as z.core.$ZodTypes)._zod.def.type === 'transform' ? def.out : def.in);
    case 'lazy': return inputNamesTarget(def.getter());
    default: return false;
  }
}

function readNamedTargets(input: unknown, otherComputerFields: readonly string[] = []): ExternalActionTargetV1[] {
  if (Array.isArray(input)) return input.flatMap(value => readNamedTargets(value, otherComputerFields));
  if (!input || typeof input !== 'object') return [];
  return Object.entries(input).flatMap(([key, value]): ExternalActionTargetV1[] => {
    // Teardown lists its computers as plain IDs.
    if (key === 'machines' && Array.isArray(value) && value.every(id => typeof id === 'string')) return readNamedTargets({ machineIds: value });
    if (NAMED_TARGET_PARENTS.has(key) || otherComputerFields.includes(key)) return readNamedTargets(value, otherComputerFields);
    // An expected value is only compared with the current one.
    const kind = /^(?!expected)\w*(session|machine)Ids?$/i.exec(key)?.[1]?.toLowerCase();
    return !kind ? [] : (Array.isArray(value) ? value : [value]).flatMap((id): ExternalActionTargetV1[] => typeof id !== 'string' ? []
      : [kind === 'session' ? { kind: 'session', sessionId: id } : { kind: 'machine', machineId: id }]);
  });
}

/** The one Session a memory search stays in. Every other scope or corpus searches what the computer indexed of the whole Account. */
function readMemorySearchSession(input: unknown): ExternalActionTargetV1 | null {
  const query = input && typeof input === 'object' && 'query' in input ? input.query : null;
  if (!query || typeof query !== 'object' || !('scope' in query)) return null;
  const { scope } = query;
  const corpora = 'corpora' in query ? query.corpora : undefined;
  return scope && typeof scope === 'object' && 'type' in scope && scope.type === 'session'
    && 'sessionId' in scope && typeof scope.sessionId === 'string'
    && (corpora === undefined || Array.isArray(corpora) && corpora.every(corpus => corpus === 'sessions'))
    ? { kind: 'session', sessionId: scope.sessionId } : null;
}

/** The Sessions and Machines an opened Action names besides the target it was sent to. A target-restricted token needs each of them.
 *  `null` stands for what the request reaches without naming it, which no such token has. */
export function readApiTokenActionNamedTargetsV1(actionId: string, input: unknown): readonly (ExternalActionTargetV1 | null)[] {
  const spec = readLoadedActionSpecLookup()?.(actionId);
  if (REACHES_UNNAMED_COMPUTERS_ACTION_IDS.has(actionId) && input !== undefined && readNamedTargets(input).length === 0) return [null];
  // Only its folder ID tells which computer holds the copy to delete.
  if (actionId === PROJECT_WORKER_COPY_RETIRE_ACTION_ID_V1 && !!input && typeof input === 'object' && 'removeTargetCopy' in input && input.removeTargetCopy !== undefined) return [null];
  if (actionId === MEMORY_SEARCH_ACTION_ID_V1 && input !== undefined) return [readMemorySearchSession(input)];
  if (spec?.executionPlacement === 'client' && input !== undefined) {
    const named = readNamedTargets(input);
    return named.length > 0 ? named : [null];
  }
  const otherComputerFields = API_TOKEN_OTHER_COMPUTER_FIELDS_V1.get(actionId);
  if (otherComputerFields) return readNamedTargets(input, otherComputerFields);
  // Home checks each Session of a list itself, with the computer it runs on.
  return spec?.executionPlacement === 'account' && spec.serverTransport?.sessionBatchOp === undefined && (spec.serverTransport || spec.sideEffectClass !== 'read' && spec.sideEffectClass !== 'write')
    ? readNamedTargets(input) : [];
}

export function isApiTokenGrantWithinV1(child: ApiTokenGrantV1, parent: ApiTokenGrantV1): boolean {
  const subset = (c: readonly string[] | null, p: readonly string[] | null) => p === null || (c !== null && c.every((item) => p.includes(item)));
  if (child.deployApproval === 'automatic' && parent.deployApproval !== 'automatic'
    || child.approve && !parent.approve || !subset(child.origins, parent.origins)
    || !subset(child.automationIds ?? null, parent.automationIds ?? null)
    || (parent.oauth !== undefined && (child.oauth?.resource !== parent.oauth.resource || child.oauth?.scope !== parent.oauth.scope))
    || hasApiTokenEncryptedContentConsentV1(child) && !hasApiTokenEncryptedContentConsentV1(parent)
    || !subset(child.models?.map(modelKey) ?? null, parent.models?.map(modelKey) ?? null)
    || !subset(child.permissionModes?.map((mode) => parseAgentPermissionIntentV1Alias(mode)!) ?? null,
      parent.permissionModes?.map((mode) => parseAgentPermissionIntentV1Alias(mode)!) ?? null)) return false;
  if (readApiTokenGrantAvailabilityV1(parent) || readApiTokenGrantAvailabilityV1(child)) return false;
  if (parent.approvalProfile && 'profileRevision' in parent.approvalProfile
    && (!child.approvalProfile || !('profileRevision' in child.approvalProfile)
      || child.approvalProfile.profileId !== parent.approvalProfile.profileId
      || child.approvalProfile.profileRevision.headerVersion !== parent.approvalProfile.profileRevision.headerVersion
      || child.approvalProfile.profileRevision.bodyVersion !== parent.approvalProfile.profileRevision.bodyVersion)) return false;
  for (const [actionId, row] of Object.entries(parent.actionPolicy ?? {})) {
    const childRow = child.actionPolicy?.[actionId];
    if (!actionGranted(child, actionId, undefined, undefined, undefined, null)) continue;
    if (row.enabled === false || row.approvalRequiredSurfaces?.some(surface => !childRow?.approvalRequiredSurfaces?.includes(surface))
      || row.disabledSurfaces?.some(surface => !childRow?.disabledSurfaces?.includes(surface))) return false;
  }
  if (parent.actions !== null || parent.approvalProfile !== undefined) {
    if (child.actions === null && (!child.approvalProfile
      || child.approvalProfile.profileId !== parent.approvalProfile?.profileId)) return false;
    // The invocation wrapper grants no authority by itself; the selected contribution is scoped by its qualified ID.
    const ordinaryIdWithin = (id: string) => id === ACTION_INVOKE_ACTION_ID_V1
      || (DECISION_ACTION_IDS as readonly string[]).includes(id)
      || APPROVAL_OBSERVATION_IDS.has(id)
      || actionGranted(parent, id, undefined, undefined, undefined, null);
    if (child.actions && (!child.actions.ids.every(ordinaryIdWithin)
      || !child.actions.families.every((family: ActionIdFamilyV1) => parent.actions?.families.includes(family)
        || (ACTION_ID_FAMILIES_V1[family] as readonly string[]).every(ordinaryIdWithin)))) return false;
  }
  if (parent.targets !== null && (child.targets === null
    || !subset(child.targets.sessions, parent.targets.sessions)
    || !subset(child.targets.machines, parent.targets.machines)
    || !subset(child.targets.environments ?? [], parent.targets.environments ?? []))) return false;
  if (actionGranted(child, 'session.spawn_new')) {
    if (parent.create !== null) {
      if (child.create === null || child.create.machineId !== parent.create.machineId
        || child.create.agentTargetKey !== parent.create.agentTargetKey
        || !placementsEqual(child.create.placement, parent.create.placement)
        || !connectedServiceBindingsEqual(child.create.connectedServices, parent.create.connectedServices)) return false;
    } else if (child.create !== null && !isApiTokenGrantTargetMemberV1(parent, { kind: 'machine', machineId: child.create.machineId })) return false;
  }
  return true;
}

export function isModelRefGrantedV1(constraints: CallerInputConstraintsV1, ref: ProviderBoundModelRef | SessionModelRefV2 | 'automatic'): boolean {
  if (constraints.models === null) return true;
  if (ref === 'automatic' || 'source' in ref && (ref.source === 'team_resource' || ref.source === 'connected_account')) return false;
  const accountOrNative: ProviderBoundModelRef = 'source' in ref
    ? { agentTargetKey: ref.agentTargetKey, modelId: ref.modelId,
      providerConnectionId: ref.source === 'account_provider_connection' ? ref.providerConnectionId : null }
    : ref;
  return !isNativeAutomaticModelSelectionInputV1(accountOrNative)
    && constraints.models.some((candidate) => modelKey(candidate) === modelKey(accountOrNative));
}
/** Intersect every authenticated caller constraint using the canonical model membership rule. */
export function isModelRefGrantedByConstraintsV1(
  constraints: readonly (CallerInputConstraintsV1 | undefined)[],
  ref: Parameters<typeof isModelRefGrantedV1>[1],
): boolean {
  return constraints.every(constraint => constraint === undefined || isModelRefGrantedV1(constraint, ref));
}
/** Keep a permitted selection, or use the first permitted model in grant order. */
export function resolveEffectiveApiTokenModelRefV1<Current extends ProviderBoundModelRef | SessionModelRefV2 | 'automatic' = 'automatic'>(
  constraints: Pick<CallerInputConstraintsV1, 'models'>,
  ref?: Current,
  agentTargetKey?: string,
): ProviderBoundModelRef | Current | 'automatic' | null {
  const current = ref ?? 'automatic';
  const models = constraints.models === null ? null
    : constraints.models.filter((ref) => agentTargetKey === undefined || ref.agentTargetKey === agentTargetKey);
  if (models === null) return current === 'automatic' || agentTargetKey === undefined
    || current.agentTargetKey === agentTargetKey ? current : 'automatic';
  const input = { models, permissionModes: null };
  if ((current === 'automatic' || agentTargetKey === undefined || current.agentTargetKey === agentTargetKey)
    && isModelRefGrantedV1(input, current)) return current;
  return models?.find((candidate) => isModelRefGrantedV1(input, candidate)) ?? null;
}
/** Shared creation/session default, retaining a permitted choice in canonical intent vocabulary. */
export function resolveEffectiveApiTokenPermissionModeV1(
  constraints: Pick<CallerInputConstraintsV1, 'permissionModes'>,
  current?: SessionPermissionMode,
): AgentPermissionIntentV1 | null {
  if (current !== undefined && isPermissionModeGrantedV1({ ...constraints, models: null }, current)) {
    return parseAgentPermissionIntentV1Alias(current);
  }
  const mode = constraints.permissionModes === null ? 'default' : constraints.permissionModes[0];
  return mode === undefined ? null : parseAgentPermissionIntentV1Alias(mode);
}
export function isPermissionModeGrantedV1(constraints: CallerInputConstraintsV1, mode: SessionPermissionMode): boolean {
  const intent = parseAgentPermissionIntentV1Alias(mode);
  return constraints.permissionModes === null || (intent !== null
    && constraints.permissionModes.some((candidate) => parseAgentPermissionIntentV1Alias(candidate) === intent));
}
export function isOriginAllowedByApiTokenGrantV1(grant: ApiTokenGrantV1, origin: string): boolean {
  return grant.origins.includes(origin);
}
export function resolveApiTokenSessionCapabilityCeilingV1(grant: ApiTokenGrantV1): ReadonlySet<SocketRpcSessionWriteAuthorityV1> {
  if (readApiTokenGrantAvailabilityV1(grant)) return new Set();
  const capabilities = new Set<SocketRpcSessionWriteAuthorityV1>(['readTranscript']);
  if (actionGranted(grant, SESSION_MESSAGE_SEND_ACTION_ID_V1) || actionGranted(grant, 'session.turn.cancel')
    || actionGranted(grant, 'session.compact')) capabilities.add('submitAgentInput');
  if (actionGranted(grant, 'session.stop')) capabilities.add('stopSession');
  if (actionGranted(grant, 'session.archive')) capabilities.add('archiveSession');
  if (grant.approve) capabilities.add('approveRuntimePermissions');
  return capabilities;
}
