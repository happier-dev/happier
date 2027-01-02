import { MACHINE_REPAIR_ACTION_IDS_V1 } from '../machines/managed/repairActionIdsV1.js';
import { MachineRepairRefusalV1Schema } from '../machines/managed/repairCredentialV1.js';
export { splitCommunityIndexPublisherRequestV1, type CommunityIndexPublisherDestinationV1 } from './communityIndexPublisher.js';
import { ReviewCreationAudienceErrorV1Schema } from '../reviews/reviewCreationAudienceV1.js';
import { ReviewHumanErrorV1Schema } from '../reviews/reviewHumanV1.js';
import { REVIEW_GET_CONTENT_ARTIFACT_QUERY_V1, REVIEW_GET_ROUND_EVIDENCE_QUERY_V1, REVIEW_GET_HEADER_ARTIFACT_QUERY_V1, REVIEW_GET_KNOWN_CONTENT_ARTIFACT_TAG_QUERY_V1, ReviewCommentReadErrorV1Schema, ReviewGetHttpResponseV1Schema, ReviewGetRequestV1Schema, REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1, ReviewListRequestV1Schema } from '../reviews/reviewListV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { AccountAvatarUpdateErrorV1Schema, AccountUsernameUpdateErrorV1Schema } from '../account/profile.js';
import { z } from '../zodRuntimePolicy.js';
import { PublicProfilePreparedRequestV1Schema, PublicProfileMutationResultV1Schema,
  type PublicProfilePreparedRequestV1 } from '../account/publicProfilePublication.js';
import { ACTION_ID_FAMILIES_V1, ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1, ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1,
  ACCOUNT_API_TOKENS_REVOKE_ACTION_ID_V1, AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1,
  ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
  COMMUNITY_INDEX_ACTION_IDS_V1, HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1, HOME_REVIEW_READ_ACTION_IDS_V1,
  MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
  MACHINE_MAINTENANCE_GET_ACTION_ID_V1, MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
  SESSION_FOLLOW_PREFERENCES_GET_ACTION_ID_V1, SESSION_FOLLOW_PREFERENCES_SET_ACTION_ID_V1 } from './actionIds.js';
import { MachineDriveReachFailureV1Schema } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { MachineMaintenanceFailureV1Schema } from '../machines/maintenanceWindowV1.js';
import { MACHINE_POOL_ACTION_IDS_V1 } from '../machines/pools/actionIdsV1.js';
import { MachinePoolErrorV1Schema } from '../machines/pools/v1.js';
import { HomeMonitorPlacementSetFailureV1Schema } from '../automations/automationApiV3.js';
import { AlwaysOnAddOnSetFailureV1Schema, AlwaysOnServerEnrollmentSetFailureV1Schema,
  CustomerReferralFailureV1Schema, PlanResetRedeemFailureV1Schema } from '../plans/accountPlanV1.js';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from './actionIdsReviewHumanV1.js';
import { FriendsMutationErrorSchema } from '../social/friends.js';

import { HOME_GOVERNANCE_ACTION_IDS_V1 } from '../home/governance/actionsV1.js';
import { TEAM_HOME_ACTION_IDS_V1 } from '../teams/actionsV1.js';
import { TEAM_FIXED_SETTINGS_HTTP_PROJECTION_V1 } from '../teams/managedDefaults.js';
import { LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1 } from '../teams/managedSessionDefaultsV1.js';
import { TeamCreationResultV1Schema, TeamSummaryV1Schema, TeamsPageV1Schema } from '../teams/projections.js';
import { HomeGovernancePolicyProjectionV1Schema, HomeGovernanceReadResultV1Schema } from '../home/governance/projection.js';
import { MANAGED_IDENTITY_PROVIDER_ACTION_IDS_V1 } from '../identity/providers.js';
import {
  MANAGED_GITHUB_APP_ACTION_IDS_V1,
  MANAGED_GITHUB_APPS_REGISTRATION_QUERY_V1,
  ManagedGitHubAppsListInputV1Schema,
} from '../identity/githubApps.js';
import { getActionSpec } from './actionSpecs.js';
import { isSessionFollowActionIdV1, readSessionFollowReadSessionIdV1, SessionFollowActionInputSchemasV1, type SessionFollowActionIdV1 } from '../sessions/follow/actions.js';
import { resolveSessionFollowActionRequest } from '../sessions/follow/actionTransport.js';
import { followListIncludesRulesV1 } from '../sessions/follow/sessionFollowListV1.js';
import {
  PROJECT_DEPLOYMENT_DEFAULTS_READ_ACTION_ID_V1,
  PROJECT_SOURCE_CREATE_ACTION_ID_V1,
  PROJECT_SOURCE_LIST_ACTION_ID_V1,
  PROJECT_SOURCE_READ_ACTION_ID_V1,
  PROJECT_SOURCE_UPDATE_ACTION_ID_V1,
} from './specs/projectSourcesActionIdsV1.js';
import { bindHomeDomainHttpRequestV1, type HomeDomainHttpRequestV1 } from './homeDomainHttpBinding.js';
import { HOME_POLICY_WIDENING_UNCONFIRMED_MESSAGE, HomeGovernanceErrorV1Schema, projectAccountErasureDeploymentActionDetailsV1 } from '../home/governance/errors.js';
import { HomeMtlsMappingReviewV1Schema, HomeSettingsInvalidErrorV1Schema } from '../home/governance/settings.js';
import { TEAM_AUTHENTICATION_REQUIRED_MESSAGE, TEAM_SEAT_APPROVAL_NEEDED_MESSAGE, TeamErrorV1Schema } from '../teams/errors.js';
import { TeamSeatPaymentFailedV1Schema } from '../teams/teamSeatsV1.js';
import { TeamIdentityErrorV1Schema } from '../teams/identity/errors.js';
import { HOME_IDENTITY_ACTION_IDS_V1 } from '../teams/identity/actionIds.js';
import { TeamDirectoryErrorV1Schema } from '../teams/directory/v1.js';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceErrorV1Schema } from '../teams/credentials/resourceV1.js';
import { ManagedIdentityProviderErrorV1Schema } from '../identity/providers.js';
import { ManagedGitHubAppCloneSourcesErrorV1Schema, ManagedGitHubAppErrorV1Schema } from '../identity/githubApps.js';
import { AccountIdentityDisconnectRefusalV1Schema } from '../auth/accountSecurity.js';
import { AccountDirectoryRouteErrorResponseV1Schema } from '../auth/accountDirectory.js';
import { ProviderErrorV1Schema } from '../providers/errors.js';
import { DeploymentActionFailureV1Schema, DeploymentTeamAuthenticationRequiredV1Schema } from '../deployments/deploymentActionsV1.js';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_ACTION_IDS_V1, DEPLOYMENT_VERSION_ACTION_IDS_V1 } from '../deployments/deploymentActionIdsV1.js';
import { HostedAnalyticsQueryFailureV1Schema } from '../deployments/hostedAnalyticsQueryV1.js';
import { ProjectDeploymentDefaultsFailureV1Schema } from '../projects/projectDeploymentDefaultsV1.js';
import { ProjectSourcesFailureV1Schema } from '../projects/sources/projectSourceV1.js';
import {
  SavedSecretResourceActionErrorV1Schema,
} from '../account/settings/savedSecretResourceActionsV1.js';
import { SHARED_SAVED_SECRET_ACTION_IDS_V1, isSharedSavedSecretHomeActionIdV1 } from '../account/settings/savedSecretResourceActionIdsV1.js';
import { PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1, PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1 } from '../plugins/webhooks/endpointActionIdsV1.js';
import { HOSTED_DATA_VIEW_ACTION_IDS_V1 } from '../dataViews/hostedDataViewActionIdsV1.js';
import { HostedDataViewActionFailureV1Schema } from '../dataViews/hostedDataViewActionsV1.js';
import { USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 } from '../usage/usageActionIdsV1.js';
import { ACCOUNT_PLAN_GET_ACTION_ID, CUSTOMER_REFERRAL_CLAIM_ACTION_ID, CUSTOMER_REFERRAL_LINK_ACTION_ID, PLANS_RESET_REDEEM_ACTION_ID, SESSION_RETENTION_COPY_DELETE_ACTION_ID_V1, SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1, SESSION_RETENTION_SUMMARY_GET_ACTION_ID_V1, SUPPORTER_ASK_CLOSE_ACTION_ID_V1, SUPPORTER_RING_SET_ACTION_ID_V1,
  SUPPORTER_CREDITS_LIST_ACTION_ID_V1, SUPPORTER_PROFILE_GET_ACTION_ID_V1, SUPPORTER_PROFILE_UPDATE_ACTION_ID_V1 } from './actionIds.js';
import {
  SUPPORTER_CREDITS_PATH_V1, SUPPORTER_PROFILE_PATH_V1, SupporterCreditsUnavailableV1Schema,
  SupporterProfileActionRefusalV1Schema, SupporterRingSetRefusalV1Schema,
} from '../plans/supporterV1.js';
import { SessionLeavingKeepRefusalV1Schema } from '../retention/sessionLeavingV1.js';
import { CommunityIndexActionErrorV1Schema, CommunityIndexNotFoundV1Schema, CommunityIndexRestrictedV1Schema } from '../registries/communityIndexV1.js';
import { ArtifactQuotaExceededV1Schema } from '../artifacts/artifactActionsV1.js';
import { PLUGIN_AVAILABILITY_INTENT_READ_ACTION_ID } from './pluginAccountAdministrationActionIds.js';
import { PluginAvailabilityIntentReadErrorV1Schema } from '../plugins/availability/actions.js';
import { SOCIAL_SCHEDULED_POST_METADATA_ACTION_IDS_V1 } from '../growth/actionIdsSocialPostsV1.js';
import { CopiedStockMediaHomeRefusalV1Schema, UnsplashMediaSourceErrorV1Schema, type CopiedStockMediaHomeRefusalV1 } from '../plugins/contributions/mediaSource.js';

/**
 * Home governance and Teams are two domains but one transport family: both are
 * carried to one exact Home over the same request authority, and both are
 * decided by that Home's transaction. Composing them here gives hosts a single
 * `homeDomainAction` dependency to wire instead of two nearly identical ones.
 *
 * Everything a host needs is read from the registered Action row, which is the
 * single declaration of each intent's path and codecs. This module keeps no
 * table of its own: a parallel path or schema map is exactly the split-brain
 * that lets a route and its catalog entry drift apart.
 */
type AccountProfileHomeDomainActionIdV1 = Exclude<typeof ACTION_ID_FAMILIES_V1.account_profile[number], 'account.public_profile.preview'>;
export const HOME_DOMAIN_ACTION_IDS_V1 = [
  ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1,
  ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1,
  MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
  MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
  ...Object.values(MACHINE_REPAIR_ACTION_IDS_V1),
  MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
  MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
  ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
  ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
  ...MACHINE_POOL_ACTION_IDS_V1,
  HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1,
  USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1,
  ...DEPLOYMENT_ENVIRONMENT_ANALYTICS_ACTION_IDS_V1,
  ...DEPLOYMENT_VERSION_ACTION_IDS_V1,
  AUTOMATION_PREFERRED_SLOT_ACTION_ID_V1,
  ACCOUNT_PLAN_GET_ACTION_ID,
  SUPPORTER_RING_SET_ACTION_ID_V1,
  SUPPORTER_CREDITS_LIST_ACTION_ID_V1,
  SUPPORTER_PROFILE_GET_ACTION_ID_V1,
  SUPPORTER_PROFILE_UPDATE_ACTION_ID_V1,
  SUPPORTER_ASK_CLOSE_ACTION_ID_V1,
  SESSION_RETENTION_COPY_DELETE_ACTION_ID_V1,
  SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1,
  SESSION_RETENTION_SUMMARY_GET_ACTION_ID_V1,
  SESSION_FOLLOW_PREFERENCES_GET_ACTION_ID_V1,
  SESSION_FOLLOW_PREFERENCES_SET_ACTION_ID_V1,
  PLANS_RESET_REDEEM_ACTION_ID,
  CUSTOMER_REFERRAL_LINK_ACTION_ID,
  CUSTOMER_REFERRAL_CLAIM_ACTION_ID,
  ...ACTION_ID_FAMILIES_V1.account_profile.filter((id): id is AccountProfileHomeDomainActionIdV1 => id !== 'account.public_profile.preview'),
  ...ACTION_ID_FAMILIES_V1.friends,
  'account.identity.disconnect',
  ACCOUNT_API_TOKENS_REVOKE_ACTION_ID_V1,
  ...HOME_GOVERNANCE_ACTION_IDS_V1,
  ...Object.values(COMMUNITY_INDEX_ACTION_IDS_V1),
  ...HOME_IDENTITY_ACTION_IDS_V1,
  ...TEAM_HOME_ACTION_IDS_V1,
  ...MANAGED_IDENTITY_PROVIDER_ACTION_IDS_V1,
  ...MANAGED_GITHUB_APP_ACTION_IDS_V1,
  ...SHARED_SAVED_SECRET_ACTION_IDS_V1.filter(isSharedSavedSecretHomeActionIdV1),
  ...HOSTED_DATA_VIEW_ACTION_IDS_V1,
  ...SOCIAL_SCHEDULED_POST_METADATA_ACTION_IDS_V1,
  ...ACTION_ID_FAMILIES_V1.copied_stock_media,
  ...ACTION_ID_FAMILIES_V1.unsplash_media,
  PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1,
  PLUGIN_WEBHOOK_PRIVATE_CREDENTIAL_WRITE_ACTION_ID_V1,
  PLUGIN_AVAILABILITY_INTENT_READ_ACTION_ID,
  ...ACTION_ID_FAMILIES_V1.session_organization_resources,
  ...ACTION_ID_FAMILIES_V1.collection_space_membership,
  ...HOME_REVIEW_READ_ACTION_IDS_V1,
  ...Object.values(REVIEW_HUMAN_ACTION_IDS_V1),
  'session.delete',
  'session.folder.set',
  'session.tags.set',
  PROJECT_DEPLOYMENT_DEFAULTS_READ_ACTION_ID_V1,
  'projects.deploymentDefaults.set',
  PROJECT_SOURCE_LIST_ACTION_ID_V1,
  PROJECT_SOURCE_READ_ACTION_ID_V1,
  PROJECT_SOURCE_CREATE_ACTION_ID_V1,
  PROJECT_SOURCE_UPDATE_ACTION_ID_V1,
  'projects.sources.delete',
] as const;

export type HomeDomainActionIdV1 = typeof HOME_DOMAIN_ACTION_IDS_V1[number];

export const HomeDomainActionIdV1Schema = lazyZodSchema(() => z.enum(HOME_DOMAIN_ACTION_IDS_V1));

const HOME_DOMAIN_ACTION_ID_SET: ReadonlySet<string> = new Set(HOME_DOMAIN_ACTION_IDS_V1);

export function isHomeDomainActionIdV1(value: string): value is HomeDomainActionIdV1 {
  return HOME_DOMAIN_ACTION_ID_SET.has(value);
}

type HomeSessionFollowActionIdV1 = Exclude<SessionFollowActionIdV1, 'follow.preview'>;
type HomeBindableActionIdV1 = HomeDomainActionIdV1 | HomeSessionFollowActionIdV1;

export function isHomeSessionFollowActionIdV1(id: string): id is HomeSessionFollowActionIdV1 {
  return isSessionFollowActionIdV1(id) && id !== 'follow.preview';
}

/** Home binds Follow metadata; private rule content stays with its existing reader. */
export function isHomeDomainActionInputV1(id: string, input: unknown): boolean {
  if (!isHomeSessionFollowActionIdV1(id)) return isHomeDomainActionIdV1(id);
  if (id === 'follow.preferences.get' || id === 'follow.preferences.set') return true;
  if (readSessionFollowReadSessionIdV1(id, input) !== null) return true;
  if (id === 'follow.list') {
    const list = SessionFollowActionInputSchemasV1[id].safeParse(input);
    return list.success && list.data.direction === 'following' && list.data.receiver.kind === 'account'
      && !followListIncludesRulesV1(list.data);
  }
  if (id === 'follow.get' || id === 'follow.set' || id === 'follow.remove') {
    const relation = SessionFollowActionInputSchemasV1[id].safeParse(input);
    return relation.success && relation.data.receiver.kind === 'account' && relation.data.source.kind === 'session';
  }
  const mute = SessionFollowActionInputSchemasV1[id].safeParse(input);
  return mute.success && mute.data.receiver.kind === 'account';
}

/** Home takes these only from a person's own App, or a Machine's Action host has no route for them. */
const HOME_ACTION_IDS_WITHOUT_MACHINE_V1: ReadonlySet<string> = new Set([
  MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
  ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
  'home.mtls.test',
  ...ACTION_ID_FAMILIES_V1.collection_space_membership,
]);

/** Whether a person's Machine can carry this Home Action to Home for a remote caller. */
export function canMachineRunHomeActionV1(spec: Readonly<{ id: string; surfaces: Readonly<{ api: boolean }> }>): boolean {
  return spec.surfaces.api && !HOME_ACTION_IDS_WITHOUT_MACHINE_V1.has(spec.id);
}

/** Home-domain writes whose input carries no E2EE content. */
const HOME_CLEAR_INPUT_WRITE_ACTION_IDS_V1: ReadonlySet<string> = new Set([
  SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1,
  COMMUNITY_INDEX_ACTION_IDS_V1.use,
  COMMUNITY_INDEX_ACTION_IDS_V1.like,
  COMMUNITY_INDEX_ACTION_IDS_V1.follow,
]);

/**
 * True when Home executes this Home-domain Action from its clear input for every Account: a safe read, or a write
 * whose input carries no E2EE content. The SDK sends it untargeted and unsealed and the generic execute route serves it
 * at Home, so it never depends on a Machine the Session may no longer have. Any other write may carry E2EE content
 * (a Pool or Team name, a Session section) and goes sealed to a Machine.
 */
export function isHomeClearInputActionSpecV1(spec: Readonly<{
  id: string;
  surfaces: Readonly<{ api: boolean }>;
  safety: string;
  sideEffectClass?: string;
  serverTransport?: unknown;
}>, input?: unknown): boolean {
  if (isHomeSessionFollowActionIdV1(spec.id)) {
    return spec.surfaces.api === true && spec.serverTransport !== undefined
      && isHomeDomainActionInputV1(spec.id, input);
  }
  // A UUID selects the current Account's root. The Action policy still governs approval.
  const signedRootRevoke = spec.id === ACCOUNT_API_TOKENS_REVOKE_ACTION_ID_V1;
  const clearRepair = Object.values(MACHINE_REPAIR_ACTION_IDS_V1).some(actionId => actionId === spec.id);
  return spec.surfaces.api === true
    && (signedRootRevoke || clearRepair || (spec.safety === 'safe'
      && (spec.sideEffectClass === 'read' || HOME_CLEAR_INPUT_WRITE_ACTION_IDS_V1.has(spec.id))))
    && spec.serverTransport !== undefined
    && isHomeDomainActionIdV1(spec.id);
}

const HOME_DOMAIN_ERROR_SCHEMAS_V1 = [
  MachineRepairRefusalV1Schema,
  PluginAvailabilityIntentReadErrorV1Schema,
  CommunityIndexActionErrorV1Schema,
  ArtifactQuotaExceededV1Schema,
  AlwaysOnAddOnSetFailureV1Schema,
  AlwaysOnServerEnrollmentSetFailureV1Schema,
  MachineMaintenanceFailureV1Schema,
  MachineDriveReachFailureV1Schema,
  HomeMonitorPlacementSetFailureV1Schema,
  PlanResetRedeemFailureV1Schema,
  SupporterRingSetRefusalV1Schema,
  SupporterProfileActionRefusalV1Schema,
  SupporterCreditsUnavailableV1Schema,
  SessionLeavingKeepRefusalV1Schema,
  CustomerReferralFailureV1Schema,
  ReviewHumanErrorV1Schema,
  ReviewCreationAudienceErrorV1Schema,
  ReviewCommentReadErrorV1Schema,
  AccountAvatarUpdateErrorV1Schema,
  AccountUsernameUpdateErrorV1Schema,
  FriendsMutationErrorSchema,
  HomeGovernanceErrorV1Schema,
  HomeSettingsInvalidErrorV1Schema,
  HomeMtlsMappingReviewV1Schema,
  // Both domains use team_authentication_required. Read the Deployment form
  // before the tolerant Team form can drop the Team to sign in to.
  createAnswerReadSchema(lazyZodSchema(() => z.union([
    TeamErrorV1Schema,
    DeploymentTeamAuthenticationRequiredV1Schema,
  ]))),
  TeamSeatPaymentFailedV1Schema,
  TeamIdentityErrorV1Schema,
  TeamDirectoryErrorV1Schema,
  // Read the exact Saved Secret reason before the additive Team Credential
  // reader can discard it from a shared broker_operation_unavailable code.
  SavedSecretResourceActionErrorV1Schema,
  TeamCredentialResourceErrorV1Schema,
  ManagedIdentityProviderErrorV1Schema,
  ManagedGitHubAppErrorV1Schema,
  ManagedGitHubAppCloneSourcesErrorV1Schema,
  AccountDirectoryRouteErrorResponseV1Schema,
  DeploymentActionFailureV1Schema,
  ProjectDeploymentDefaultsFailureV1Schema,
  ProjectSourcesFailureV1Schema,
  UnsplashMediaSourceErrorV1Schema,
] as const;
const homeDomainErrorAnswer = createAnswerReadSchema(lazyZodSchema(() => z.union(HOME_DOMAIN_ERROR_SCHEMAS_V1)));

/** Says what a person has to do and where, for a refusal whose code alone would leave them stuck. */
export function describeHomeDomainRefusalV1(code: string): string {
  switch (code) {
    case 'team_authentication_required': return TEAM_AUTHENTICATION_REQUIRED_MESSAGE;
    case 'team_seats_required': return TEAM_SEAT_APPROVAL_NEEDED_MESSAGE;
    case 'home_policy_widening_unconfirmed': return HOME_POLICY_WIDENING_UNCONFIRMED_MESSAGE;
    default: return code;
  }
}

type HomeDomainActionObjectErrorV1 = z.infer<
  (typeof HOME_DOMAIN_ERROR_SCHEMAS_V1)[number]
>;
const communityIndexReadRefusalSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  CommunityIndexNotFoundV1Schema, CommunityIndexRestrictedV1Schema,
])));

/** Every code accepted by the canonical Home-domain error reader. */
// Released Homes identify a missing route with all three fields. A business
// refusal or a disabled feature must never run the old write after Home answered.
const missingSupporterRoute = lazyZodSchema(() => z.strictObject({
  error: z.literal('Not found'),
  path: z.enum([SUPPORTER_CREDITS_PATH_V1, SUPPORTER_PROFILE_PATH_V1]),
  method: z.enum(['GET', 'PATCH']),
}));

export type HomeDomainActionErrorCodeV1 =
  | 'supporter_action_route_missing'
  | HomeDomainActionObjectErrorV1['error']
  | z.infer<typeof AccountIdentityDisconnectRefusalV1Schema>['reason']
  | z.infer<typeof communityIndexReadRefusalSchema>['status']
  | z.infer<typeof ProviderErrorV1Schema>['code']
  | 'session_absent' | 'session_active' | 'session_delete_conflict'
  | z.infer<typeof HostedAnalyticsQueryFailureV1Schema>['code']
  | z.infer<typeof HostedDataViewActionFailureV1Schema>['code']
  | z.infer<typeof MachinePoolErrorV1Schema>['code']
  | CopiedStockMediaHomeRefusalV1['code'];

// The session DELETE route predates typed error codes. Keep its exact released
// refusals at the same Home error boundary as the other domain envelopes.
const SessionDeleteRefusalSchema = lazyZodSchema(() => z.strictObject({
  error: z.enum(['Session not found or not owned by user', 'Session is active', 'Session delete condition was lost']),
}));

/**
 * Reads the existing answering domain's typed refusal without creating a
 * family-level error vocabulary. Authentication and absent-route handling stay
 * with each HTTP adapter and run only when no canonical domain schema matches.
 */
export function readHomeDomainActionErrorV1(value: unknown): Readonly<{
  code: HomeDomainActionErrorCodeV1;
  details: unknown;
  actionDetails?: ReturnType<typeof projectAccountErasureDeploymentActionDetailsV1>;
}> | null {
  if (missingSupporterRoute.safeParse(value).success) return { code: 'supporter_action_route_missing', details: null };
  const copiedStock = createAnswerReadSchema(CopiedStockMediaHomeRefusalV1Schema).safeParse(value);
  if (copiedStock.success) return { code: copiedStock.data.code, details: copiedStock.data };
  const hostedDataView = createAnswerReadSchema(HostedDataViewActionFailureV1Schema).safeParse(value);
  if (hostedDataView.success) return { code: hostedDataView.data.code, details: hostedDataView.data };
  const hostedAnalytics = createAnswerReadSchema(HostedAnalyticsQueryFailureV1Schema).safeParse(value);
  if (hostedAnalytics.success) return { code: hostedAnalytics.data.code, details: hostedAnalytics.data };
  const machinePool = createAnswerReadSchema(MachinePoolErrorV1Schema).safeParse(value);
  if (machinePool.success) return { code: machinePool.data.code, details: machinePool.data };
  const communityIndexRead = communityIndexReadRefusalSchema.safeParse(value);
  if (communityIndexRead.success) return { code: communityIndexRead.data.status, details: communityIndexRead.data };
  const identityDisconnect = createAnswerReadSchema(AccountIdentityDisconnectRefusalV1Schema).safeParse(value);
  if (identityDisconnect.success) return { code: identityDisconnect.data.reason, details: identityDisconnect.data };
  const parsed = homeDomainErrorAnswer.safeParse(value);
  if (parsed.success) {
    return {
      code: parsed.data.error,
      details: (parsed.data.error === 'deployment_conflict' || parsed.data.error === 'broker_operation_unavailable')
        && 'details' in parsed.data ? parsed.data.details : parsed.data,
      ...(parsed.data.error === 'account_erasure_deployment_cleanup_required' && 'blocker' in parsed.data
        ? { actionDetails: projectAccountErasureDeploymentActionDetailsV1(parsed.data.blocker) }
        : {}),
    };
  }
  const sessionDelete = SessionDeleteRefusalSchema.safeParse(value);
  if (sessionDelete.success) return {
    code: sessionDelete.data.error === 'Session not found or not owned by user'
      ? 'session_absent'
      : sessionDelete.data.error === 'Session is active'
        ? 'session_active'
        : 'session_delete_conflict',
    details: sessionDelete.data,
  };
  const provider = createAnswerReadSchema(ProviderErrorV1Schema).safeParse(value);
  return provider.success
    ? { code: provider.data.code, details: provider.data }
    : null;
}

export type HomeDomainActionTransportV1 = Readonly<{ method: string; path: string; preservePathFieldsInBody?: true; sessionBatchOp?: string }>;

/** The exact Home-local transport this intent declared on its Action row. */
export function homeDomainActionTransportV1(
  actionId: HomeBindableActionIdV1,
): HomeDomainActionTransportV1 {
  const transport = getActionSpec(actionId).serverTransport;
  if (!transport) {
    // A registered family row without a declared transport is a registry defect,
    // not a runtime condition a caller could recover from.
    throw new TypeError(`Home family Action declares no server transport: ${actionId}`);
  }
  return transport;
}

/** The strict domain result this intent declared on its Action row. */
export function homeDomainActionOutputSchemaV1(actionId: HomeDomainActionIdV1, preparedRequest?: PublicProfilePreparedRequestV1): z.ZodMiniType {
  if (preparedRequest) {
    bindPublicProfilePreparedHttpRequestV1(actionId, preparedRequest);
    return PublicProfileMutationResultV1Schema;
  }
  const outputSchema = actionId === 'review.get' ? ReviewGetHttpResponseV1Schema : getActionSpec(actionId).outputSchema;
  if (!outputSchema) {
    throw new TypeError(`Home family Action declares no result schema: ${actionId}`);
  }
  return outputSchema;
}

/** Current Home and Team clients request the leveled choices in these wire projections. */
export function leveledSessionSettingsHttpProjectionForOutputSchemaV1(
  schema: z.ZodMiniType,
): typeof LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1 | typeof TEAM_FIXED_SETTINGS_HTTP_PROJECTION_V1 | undefined {
  if (schema === TeamCreationResultV1Schema || schema === TeamSummaryV1Schema || schema === TeamsPageV1Schema) {
    return TEAM_FIXED_SETTINGS_HTTP_PROJECTION_V1;
  }
  return schema === HomeGovernanceReadResultV1Schema || schema === HomeGovernancePolicyProjectionV1Schema
    ? LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1 : undefined;
}

/** The strict domain input this intent declared on its Action row. */
export function homeDomainActionInputSchemaV1(actionId: HomeDomainActionIdV1): z.ZodMiniType {
  return getActionSpec(actionId).inputSchema;
}

/** The row owns any distinct host-prepared grammar consumed by HTTP binding and authorization. */
export function homeDomainActionHttpWireInputSchemaV1(actionId: HomeBindableActionIdV1): z.ZodMiniType {
  const spec = getActionSpec(actionId);
  return spec.serverTransport?.inputSchema ?? spec.inputSchema;
}

/** Bind the exact Action row and strict input to its Home-local HTTP request. */
export function bindHomeDomainActionHttpRequestV1(
  actionId: HomeBindableActionIdV1,
  input: unknown,
): HomeDomainHttpRequestV1 {
  if (isHomeSessionFollowActionIdV1(actionId) && actionId !== 'follow.preferences.get' && actionId !== 'follow.preferences.set') {
    const request = resolveSessionFollowActionRequest(actionId, input);
    return { ...request, body: request.body };
  }
  const request = bindHomeDomainHttpRequestV1({
    transport: homeDomainActionTransportV1(actionId),
    inputSchema: homeDomainActionHttpWireInputSchemaV1(actionId),
    input,
  });
  if (actionId === 'reviews.list') {
    const { includeRoundEvidence, ...body } = ReviewListRequestV1Schema.parse(request.body);
    // Keep the default page read valid on Homes that predate bundled round evidence.
    if (includeRoundEvidence === true) {
      return { ...request, path: `${request.path}?${REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1}=true`, body };
    }
  }
  if (actionId === 'review.get') {
    const { includeContentArtifact, includeRoundEvidence, includeHeaderArtifact, knownContentArtifactTag, ...body } = ReviewGetRequestV1Schema.parse(request.body);
    // Older Homes ignore projection hints and receive the same closed POST body.
    const query = new URLSearchParams();
    if (includeRoundEvidence) query.set(REVIEW_GET_ROUND_EVIDENCE_QUERY_V1, 'true');
    if (includeContentArtifact) query.set(REVIEW_GET_CONTENT_ARTIFACT_QUERY_V1, 'true');
    if (includeHeaderArtifact) query.set(REVIEW_GET_HEADER_ARTIFACT_QUERY_V1, 'true');
    if (includeContentArtifact && knownContentArtifactTag) query.set(REVIEW_GET_KNOWN_CONTENT_ARTIFACT_TAG_QUERY_V1, knownContentArtifactTag);
    return query.size ? { ...request, path: `${request.path}?${query}`, body } : request;
  }
  if (actionId === 'identity.githubApps.list') {
    const { registrationId, ...body } = ManagedGitHubAppsListInputV1Schema.parse(request.body);
    // Older Homes ignore the selector and use the same closed POST body.
    if (registrationId !== undefined) {
      return { ...request, path: `${request.path}?${MANAGED_GITHUB_APPS_REGISTRATION_QUERY_V1}=${encodeURIComponent(registrationId)}`, body };
    }
  }
  // Both closed input shapes belong to the same admitted Action. Finite Team
  // probes keep their route; known catalog sets use the existing discovery route.
  return actionId === 'teams.credentials.entitled.list' && request.body
    && typeof request.body === 'object' && 'teamIds' in request.body
    ? { ...request, path: TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 }
    : request;
}

/** Prepared disclosure bodies have a distinct closed grammar, using the same row's transport. */
export function bindPublicProfilePreparedHttpRequestV1(
  actionId: HomeDomainActionIdV1,
  input: unknown,
): HomeDomainHttpRequestV1 {
  const prepared = PublicProfilePreparedRequestV1Schema.parse(input);
  if (actionId !== `account.public_profile.${prepared.operation}`) {
    throw new TypeError('Prepared public-profile operation does not match its Action');
  }
  return bindHomeDomainHttpRequestV1({
    transport: homeDomainActionTransportV1(actionId),
    // The union above strictly validates the operation and its exact body;
    // the generic binder only consumes the already-validated object here.
    inputSchema: z.unknown(), input: prepared.body,
  });
}
