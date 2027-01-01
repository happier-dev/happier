import { isDeploymentVersionWorkflowEffectActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { projectExternalActionIssuerFailure } from './externalActionIssuerRefusal';
import { TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/teams/credentials/actionIdsV1';
import { AccountProfileResponseSchema } from '@happier-dev/protocol/account/profile';
import { MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { MACHINE_OWNER_SHARE_WRITE_INCOMPLETE } from '@happier-dev/protocol/machines/machineAccessV1';
import { createRecoverySelectedResealHistoryReader } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { REVIEW_GET_ACTION_ID_V1, isCommunityIndexPublisherActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { isFromAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { splitCommunityIndexPublisherRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { CliPrivateLabelError, createCliPrivateLabelActionOpener, openCliMachinePoolPrivateView, prepareCliPrivateLabels } from '@/api/privateLabels';
import { isSealedLimitedTokenReviewIdV1, matchesSealedLimitedTokenReviewIdV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { isReviewArtifactHeaderV1, openReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { isProvenLimitedTokenReview, requireSignedRequesterAccountContentCredentials } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { USAGE_COACH_APPLY_ACTION_ID, USAGE_HISTORY_ACTION_IDS } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext, resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { TEAM_CREDENTIAL_GET_ACTION_ID_V1, isTeamCredentialRetainedLabelActionIdV1 } from '@happier-dev/protocol/teams/credentials/actionIdsV1';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { openManagedMachineRead } from '@/machines/managed/readManagedMachine';
import { externalActionHeaderRefusalFailure, refuseExternalActionHeaders, requireExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import axios from '@/api/client/credentialAxios';
import { readWithSessionStartHomeWait } from '@/api/client/silentHomeWait';
import { requestOriginHeaders } from '@/api/client/requestOrigin';
import type { RequestOriginDeclaration } from '@happier-dev/protocol/telemetryRequestOrigin';
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1, AccountErasurePreviewResponseV1Schema, accountErasureReviewUnavailable,
  openAccountErasureReviewV1 } from '@happier-dev/protocol/auth/accountErasureReview';
import { QualifiedProviderAccountUsageOwnershipError } from '@/api/client/qualifiedConnectedAccountApi';
import { type AxiosResponse } from 'axios';
import { createHash, randomUUID } from 'node:crypto';
import { decidesSessionSectionProjectV1, executeSessionSectionActionV1, isSessionSectionActionIdV1 } from '@happier-dev/protocol/actions/sessionFolders';
import { readSessionFolderProjectFactsV1 } from '@happier-dev/protocol/sessions/organization/folders';
import { fetchSessionListQueryPage, fetchSessionSnapshotsBatch } from '@/session/transport/http/sessionsHttp';
import { readSessionPresentationContent } from '@/session/transport/encryption/sessionEncryptionContext';
import { SessionOrganizationSnapshotRequestSchema, SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { CreateOrUpdateSessionOrganizationFolderResponseSchema, DeleteSessionOrganizationFolderResponseSchema, SetWorkflowFolderAssignmentResponseV1Schema } from '@happier-dev/protocol/sessions/organization/mutations';
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, SessionOrganizationBatchResponseV1Schema, readSessionOrganizationBatchResponseV1 } from '@happier-dev/protocol/sessions/organization/batch';
import { EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, ExternalActionResponseEnvelopeV1Schema, readActionCredentialScopeDeniedHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { type UsageModelPriceReadInput, type UsageModelPriceReadResult } from '@happier-dev/protocol/usage/usageModelPriceDelivery';
import { readRetainedVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { ACCOUNT_API_TOKENS_APPROVAL_PROFILE_BIND_ACTION_ID_V1, ACCOUNT_API_TOKENS_APPROVAL_PROFILE_RETRY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { prepareApiTokenApprovalProfileUpdateV1, resolveOwnApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { isApiTokenStatementCurrentV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, EMBED_SESSION_BINDING_REQUIRED_ERROR, type AccountApiTokenApprovalProfileUpdateV1, type AccountApiTokensCreateHttpInputV1, type AccountApiTokensUpdateHttpInputV1, AccountApiTokensServerErrorV1AnswerSchema, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, AccountApiTokensCreateActionInputV1Schema, AccountApiTokensCreateActionOutputV1Schema, AccountApiTokensListActionInputV1Schema, AccountApiTokensListActionOutputV1Schema, AccountApiTokensRevokeActionInputV1Schema, AccountApiTokensRevokeActionOutputV1Schema, AccountApiTokensRevokeAllActionInputV1Schema, AccountApiTokensRevokeAllActionOutputV1Schema, AccountApiTokensUpdateActionInputV1Schema, AccountApiTokensUpdateActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { ProjectWorkerActionInputSchemasV1 } from '@happier-dev/protocol/actions/specs/projectWorkers';
import type { ActionExecuteFailure, ActionExecutorDeps, ActionId, ActionExecutorContext, ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol';
import { createAccountServerWorkspaceWorkerPreferenceClient } from '@/api/workspaces/workspaceWorkerPreferences';
import { observeProjectServicePlacementActualV1 } from '@happier-dev/protocol/workspaces/projectServicePlacementV1';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { deriveLocalRepositoryMachineIdsForRepositoryV1 } from '@happier-dev/protocol/machines/pools/machinePoolPlacement';
import { readProjectAccountRowsObservation } from '@/workspaces/projectAccountRows';
import { listCurrentAccountMachines, readCurrentAccountMachinePreparationCleanupHost } from '@/api/machine/resolveCurrentAccountMachineTarget';
import { createAccountServerMachineFinitePolicyClient } from '@/api/machine/accountServerMachineFinitePolicyClient';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, sameAccountSettingsReadCustody } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { fingerprintAccountSettingsContentRoot } from '@/settings/accountSettings/accountSettingsEncryptionMaterial';
import { readAccountSettingsSecretReadCustody } from '@/settings/secrets/settingsSecretsKey';
import { ACCOUNT_EMAIL_CHANGE_REQUEST_PATH_V1, ACCOUNT_PASSWORD_CHANGE_PATH_V1, ACCOUNT_PASSWORD_ENROLL_PATH_V1, ACCOUNT_PASSWORD_REMOVE_PATH_V1, ACCOUNT_SECURITY_PATH_V1, AccountEmailChangeRequestResponseV1Schema, AccountEmailChangeRequestV1Schema, AccountPasswordChangeRequestV1Schema, AccountPasswordEnrollRequestV1Schema, AccountPasswordMutationResponseV1Schema, AccountPasswordRemoveRequestV1Schema, AccountSecurityGetResponseV1Schema, AccountSecurityRouteErrorV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import { ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1, AccountSessionsSignOutEverywhereActionInputV1Schema, AccountSessionsSignOutEverywhereServerOutputV1Schema } from '@happier-dev/protocol/auth/accountSessions';
import { ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1, isReviewHumanActionIdV1, isSessionOrganizationTagDisplayActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { AccountSignInNotFoundSchema, AccountSignInsListOutputSchema, AccountSignInsRevokeOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';
import { ReviewHumanStateV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { executeCliReviewHumanAction } from '@/api/reviewHumanAction';
import { bindHomeDomainActionHttpRequestV1, bindPublicProfilePreparedHttpRequestV1, homeDomainActionOutputSchemaV1, leveledSessionSettingsHttpProjectionForOutputSchemaV1, readHomeDomainActionErrorV1, describeHomeDomainRefusalV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { USAGE_COACH_DISMISS_ACTION_ID, USAGE_PRICE_ACTION_IDS, USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import {
  checkWorkSpendingLimitV1, type UsageActionSpendingLimitCheckInputV1,
  type WorkSpendingLimitCheckInputV1, type WorkSpendingLimitCheckResultV1,
} from '@happier-dev/protocol/usage/workSpendingLimitV1';
import { scheduledWorkSpendingLimitUsageActions } from '@/api/checkScheduledWorkSpendingLimit';
import { SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import { bindPublicProfileActionPorts } from '@happier-dev/protocol/actions/executor/publicProfileActions';
import { PublicProfileOwnerReadV1Schema } from '@happier-dev/protocol/account/publicProfilePublication';
import { buildPublicProfileSnapshot } from '@happier-dev/protocol/account/publicProfileSnapshot';
import { bindHomeDomainHttpRequestV1, classifyHomeDomainHttpMutationFailureV1, readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { bindSessionAccessActionHttpRequestV1, projectSessionAccessGrantCredentialRefusalV1 } from '@happier-dev/protocol/actions/sessionAccessActionFamily';
import { doesExternalActionConsumeRequesterAccountContentV1, getActionSpec, resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecs';
import { openReviewGetHeaderV1, REVIEW_GET_FINDINGS_HTTP_PROJECTION_V1, ReviewGetRequestV1Schema, ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { bindMachineAccessActionHttpRequestV1, machineAccessHttpAnswerReaderV1 } from '@happier-dev/protocol/actions/machineAccessActionFamily';
import { MachineAccessGrantsListResultV1Reader, MachineAccessMutationResultV1Reader, MachineAccessPrepareKeysInputV1Schema, MachineAccessRefusalV1Reader, MachineAccessRefusalV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { MachinePoolWireInputSchemasV1, type MachinePoolWireInputV1, MachinePoolWireOutputSchemasV1, openMachinePoolActionOutputV1, machinePoolActionEndpointPathV1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { MACHINE_POOL_CREATE_ACTION_ID_V1, MACHINE_POOL_GET_ACTION_ID_V1, MACHINE_POOL_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/pools/actionIdsV1';
import { MachinePresetWireInputSchemasV1, MachinePresetWireOutputSchemasV1, machinePresetActionEndpointPathV1,
  type MachinePresetWireInputV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { ManagedMachinePresetListResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { MACHINE_PRESET_ARCHIVE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/machinePresetActionIdsV1';
import { ManagedInventoryDeleteOutputV1Schema, ManagedErrorV1Schema, ManagedMachineActionInputSchemasV1, ManagedMachineActionOutputSchemasV1, ManagedMetadataControlAdmissionOutputV1Schema, managedMachineActionEndpointPathV1, projectManagedMetadataControlResultV1, resolveManagedAcquireReviewV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { executeCliManagedAccountPower } from '@/machines/managed/accountPower';
import { openCliMachinePresetsForRequester } from '@/machines/managed/presetRequesterOpening';
import { isManagedControlAdmissionActionIdV1, isManagedMetadataControlActionIdV1, MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1, MANAGED_GET_ACTION_ID_V1, MANAGED_RESIZE_ACTION_ID_V1, type ManagedMachineActionIdV1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedMachineControllerError } from '@happier-dev/cli-common/machines/managed';
import { projectConfirmedHomeActionRefusal } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { projectUnsignedHomeAuthorizationHttpFailure, SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { MachinePoolErrorV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { SessionPublicLinkCreateActionInputV1Schema, projectSessionPublicLinkActionResultV1, projectSessionPublicLinkCreateActionResultV1, projectSessionPublicLinkUpdateActionResultV1 } from '@happier-dev/protocol/sessions/access/sessionAccessActionsV1';
import {
  RemoveSessionAccessGrantRequestV1Schema, RemoveSessionAccessGrantResponseV1Schema,
  SessionAccessErrorCodeV1Schema, SetSessionAccessContextRequestV1Schema,
} from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { z } from 'zod/mini';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';

import {
  createAuthenticationHttpStatusError,
  createHttpStatusError,
  isAuthenticationError,
  isAuthenticationStatus,
  readServerRefusalCode,
} from '@/api/client/httpStatusError';
import { resolveActiveHomeHttpBaseUrl, resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { classifyActionTransportFailure, classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { configuration } from '@/configuration';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { resolveReceivedSessionRequester } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrantSchemaV1';
import {
  materializeSessionAccessGrantEnvelope,
  updateSessionShareStatement,
  SessionAccessGrantEnvelopeHostError,
} from '@/api/sessionAccessGrantEnvelopeHost';
import {
  materializeSessionPublicLinkCreateBody,
  SessionPublicLinkEnvelopeHostError,
} from '@/api/sessionPublicLinkEnvelopeHost';
import {
  resolveExternalActionServerRequestHeaders,
  type ExternalActionMachineRequestSigningKey,
} from '@/api/externalActionExecutionAuthorization';
import { captureSessionOrganizationDisplayHost } from '@/api/sessionOrganizationDisplayHost';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createProjectScopeKeyLookupV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { classifyUsageHomeHttpFailure } from '@happier-dev/protocol/usage/usageHomeHttpFailure';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { resolveUsagePageAggregation, UsageAccountingSourceSnapshot, UsagePoolSourceSnapshot, UsageQueryPoolSnapshot, UsageQuerySourceState } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, type ConnectedServicePoolSelectionGetRequestV1 } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { ConnectedServiceQuotaGetResultV1Schema, type ConnectedServiceQuotaGetResultV1 } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { PublicProfileReadResultV1Schema } from '@happier-dev/protocol/account/publicProfilePublication';
import { USAGE_PUBLIC_RECAP_ACTION_IDS, isUsagePublicRecapActionIdV1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createCliAccountKvJsonTransport, resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import type { UsageCoachSuppressionPort, UsageCoachSuppressionStateV1 } from '@happier-dev/protocol/usage/coach/coachActions';
import { readAccountSettingsV2Raw } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createActionExecuteFailureError, ActionExecuteFailureAnswerSchema, parseActionExecuteFailure, projectActionFailureCauseV1, readActionErrorCodeV1, readUnexpectedActionErrorDiagnosticV1, type AccountActionHttpFailureDetailsV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { readVerifiedDaemonReplayHome } from '@happier-dev/protocol/actions/actionExecutor';
import { withActionFailureCauseDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';

const publicProfileOwnerAnswer = answerReader(PublicProfileOwnerReadV1Schema);
const machineBatchAnswer = answerReader(MachineReadBatchResponseV1Schema);
const accountProfileAnswer = answerReader(AccountProfileResponseSchema);
const accountSettingsV2Answer = answerReader(AccountSettingsV2GetResponseSchema);

export type AccountServerActionDeps = Pick<
  ActionExecutorDeps,
  | 'accountSessionsSignOutEverywhereAction'
  | 'accountSignInsListAction'
  | 'accountSignInsRevokeAction'
  | 'accountSignInsRevokeLegacyAction'
  | 'accountApiTokensCreateAction'
  | 'accountApiTokensUpdateAction'
  | 'accountApiTokenApprovalProfileAction'
  | 'accountApiTokensListAction'
  | 'accountApiTokensRevokeAction'
  | 'accountApiTokensRevokeAllAction'
  | 'accountSecurityGetAction'
  | 'accountIdentityConnectAction'
  | 'accountPasswordEnrollAction'
  | 'accountPasswordChangeAction'
  | 'accountPasswordRemoveAction'
  | 'accountEmailChangeRequestAction'
  | 'machinePoolAction'
  | 'machinePresetOpen'
  | 'machinePresetAction'
  | 'machinePresetArchive'
  | 'managedInventoryDelete'
  | 'managedMachineAction'
  | 'homeDomainAction'
  | 'readAccountErasureReview'
  | 'privateLabelOpen'
  | 'privateLabelPrepare' | 'teamCredentialShareRecord' | 'itemShareRecord'
  | 'prepareSavedSecretGrantRecipients'
  | 'sessionAccessAction'
  | 'machineAccessAction'
  | 'projectWorkerAction'
  | 'usageActions'
  | 'publicProfileActions'
>;

type AccountServerActionDepsWithWorkSpendingLimitV1 = AccountServerActionDeps & Readonly<{
  usageActions: NonNullable<ActionExecutorDeps['usageActions']> & Readonly<{
    checkWorkSpendingLimitV1(input: UsageActionSpendingLimitCheckInputV1, context: ActionExecutorContext): Promise<WorkSpendingLimitCheckResultV1>;
  }>;
}>;

export type AccountServerActionFixedHome =
  | Readonly<{ serverId?: undefined; serverHttpBaseUrl?: undefined }>
  | Readonly<{ serverId: string; serverHttpBaseUrl: string }>;


type AccountServerActionParams<TInputSchema extends z.ZodMiniType, TOutputSchema extends z.ZodMiniType> = Readonly<{
  headers: Readonly<Record<string, string>>;
  path: string;
  input: z.input<TInputSchema>;
  inputSchema: TInputSchema;
  outputSchema: TOutputSchema;
  serverHttpBaseUrl?: string;
  signal?: AbortSignal;
}>;

const PublicShareDeleteHttpResponseSchema = z.looseObject({
  success: z.literal(true),
});

function accountHttpOutcomeUnknown(category: AccountActionHttpFailureDetailsV1['category']): ActionExecuteFailure {
  return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { category } };
}

function accountHttpTransportOutcomeUnknown(error: unknown): ActionExecuteFailure {
  return accountHttpOutcomeUnknown(classifyServerEndpointError(error).kind === 'timeout' ? 'transport_timeout' : 'transport_error');
}

async function executeAccountSecurityAction<TInputSchema extends z.ZodMiniType, TOutputSchema extends z.ZodMiniType>(
  params: AccountServerActionParams<TInputSchema, TOutputSchema>,
): Promise<z.output<TOutputSchema> | ActionExecuteFailure> {
  const response = await axios.post<unknown>(
    `${params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()}${params.path}`,
    params.inputSchema.parse(params.input),
    {
      headers: {
        ...params.headers,
        'Content-Type': 'application/json',
      },
      timeout: 15_000,
      ...(params.signal ? { signal: params.signal } : {}),
      validateStatus: () => true,
    },
  );
  return projectAccountSecurityResponse(response, params.outputSchema);
}

async function executeAccountSecurityGet<TOutputSchema extends z.ZodMiniType>(
  params: Readonly<{
    headers: Readonly<Record<string, string>>;
    path: string;
    outputSchema: TOutputSchema;
    serverHttpBaseUrl?: string;
    signal?: AbortSignal;
  }>,
): Promise<z.output<TOutputSchema> | ActionExecuteFailure> {
  const response = await axios.get<unknown>(
    `${params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()}${params.path}`,
    {
      headers: params.headers,
      timeout: 15_000,
      ...(params.signal ? { signal: params.signal } : {}),
      validateStatus: () => true,
    },
  );
  return projectAccountSecurityResponse(response, params.outputSchema);
}

function projectAccountSecurityResponse<TOutputSchema extends z.ZodMiniType>(
  response: Readonly<{ status: number; data: unknown }>,
  outputSchema: TOutputSchema,
): z.output<TOutputSchema> | ActionExecuteFailure {
  if (response.status >= 400) {
    const failure = AccountSecurityRouteErrorV1Schema.safeParse(response.data);
    if (failure.success) return { ok: false, errorCode: failure.data.error, error: failure.data.error };
    if ([404, 405, 501].includes(response.status)) return { ok: false, errorCode: 'unsupported', error: 'unsupported' };
  }
  if (isAuthenticationStatus(response.status)) {
    throw createAuthenticationHttpStatusError(
      response.status,
      `Authentication failed while executing Account Security Action (${response.status})`,
      response.data,
    );
  }
  if (response.status < 200 || response.status >= 300) {
    throw createHttpStatusError(
      response.status,
      `Failed to execute Account Security Action (${response.status})`,
    );
  }
  return outputSchema.parse(response.data);
}


/**
 * Thin CLI/daemon adapter for Account-server-owned auth Actions. The canonical
 * ActionExecutor retains admission and authority decisions; this dependency
 * only reaches the existing Account-scoped HTTP owners with the daemon's
 * configured signed Account credential.
 */
function describeSessionAccessRefusal(code: string, sharing: boolean): string {
  return sharing && code === 'session_access_forbidden'
    ? `${code}: Only the owner and Session admins can change who has access.` : code;
}

export function createAccountServerActionDeps(input: Readonly<{
  token: string;
  /** Executing host identity captured by the daemon, retained across approval replay. */
  machineId?: string;
  /** Called immediately before a Home Action request is handed to Axios. */
  onRequestIssued?: () => void;
  homeReadOrigin?: RequestOriginDeclaration;
  /** Transport deadline for the optional pre-Send entitlement observation. */
  credentialEntitlementReadTimeoutMs?: number;
  /** Existing Machine installation key used only for Home-authorized external Action requests. */
  externalActionMachineRequestPrivateKey?: ExternalActionMachineRequestSigningKey;
  externalActionMachineInstallationId?: string;
  /** Exact Account credential material used only by trusted host-side encryption adapters. */
  credentials?: StoredCredentials;
  installedReviewCredentials?: StoredCredentials;
  savedSecretOperationContext?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1;
  /** Optional local notification; approved creation also returns the full URL. */
  onPublicLinkIssued?: (link: ArtifactPublicLinkIssuedV1) => void | Promise<void>;
  /** Incumbent credential/scope owner; checked around private direct-grant materialization. */
  isCredentialCurrent?: () => boolean | Promise<boolean>;
  /** Cryptographic Home identity observed from the bound endpoint's feature projection. */
  serverIdentityId?: string;
  /** Exact Home feature projection used by trusted Session-detail consumers. */
  resolveServerFeaturesSnapshot?: () =>
    | CliServerFeaturesSnapshot
    | undefined
    | Promise<CliServerFeaturesSnapshot | undefined>;
  /** The daemon shares History across invocations of its finite Action executor. */
  usageHistoryPort?: ReturnType<typeof import('@/usage/readCliUsageHistory').createCliUsageHistoryPort>;
  openTeamCredentialQuotaTunnel?: import('@/providers/broker/teamCredentialQuotaClient').TeamCredentialQuotaTunnelOpen;
  readTeamCredentialQuotaOnMachine?: import('@/providers/broker/teamCredentialQuotaClient').TeamCredentialQuotaReader;
  /** Optional process-lifetime endpoint binding for long-lived executors such as MCP. */
}> & AccountServerActionFixedHome): AccountServerActionDepsWithWorkSpendingLimitV1 {
  if (
    (input.serverId === undefined) !== (input.serverHttpBaseUrl === undefined)
    || (input.serverId !== undefined && input.serverId.trim().length === 0)
    || (input.serverHttpBaseUrl !== undefined && input.serverHttpBaseUrl.trim().length === 0)
  ) {
    throw new Error('fixed_action_server_target_incomplete');
  }
  const serverHttpBaseUrl = input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const credentials = input.credentials?.token === input.token ? input.credentials : { token: input.token, encryption: null };
  const serverId = input.serverId ?? configuration.activeServerId;
  // Local routing/profile identity never substitutes for cryptographic Home
  // identity. External invocation authority compares only the explicit
  // serverIdentityId; ordinary daemon-bearer work does not consume it, so
  // supported ordinary V1 credentials are preserved while a missing
  // cryptographic identity fails closed instead of falling back to serverId.
  const serverIdentityId = input.serverIdentityId;
  const homeMismatch = (): ActionExecuteFailure =>
    ({ ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' });
  const accountServerTargetMismatch = async (actionContext: ActionExecutorContext | undefined): Promise<ActionExecuteFailure | null> => {
    const replayHome = readVerifiedDaemonReplayHome(actionContext);
    if (replayHome !== undefined) return replayHome === serverIdentityId ? null : homeMismatch();
    return actionContext?.serverId && !await isServerProfileHomeIdentity(serverId, actionContext.serverId)
      ? homeMismatch() : null;
  };
  const accountOperandMatchesHome = (targetServerId: string, context: ActionExecutorContext): boolean | Promise<boolean> => {
    const replayHome = readVerifiedDaemonReplayHome(context);
    return replayHome === undefined ? isServerProfileHomeIdentity(serverId, targetServerId) : targetServerId === replayHome;
  };
  // Home answered 401/403: its authentication verdict. A local header refusal keeps its typed reason instead.
  const homeAuthenticationRefused = (): ActionExecuteFailure => ({
    ok: false,
    errorCode: 'not_authenticated',
    error: 'not_authenticated',
  });
  // This port has no signed external carrier; the refusal keeps the invocation's requestId.
  const externalTransportUnsupported = (context: ActionExecutorContext | undefined): ActionExecuteFailure =>
    externalActionHeaderRefusalFailure(refuseExternalActionHeaders('external_transport_unsupported',
      context?.externalActionExecutionAuthorization?.binding.requestId));
  const qualifiedHomeActionFailure = async (params: Readonly<{
    actionId: string;
    homeId: string;
    context?: ActionExecutorContext;
    signal?: AbortSignal;
  }>): Promise<ActionExecuteFailure | null> => {
    const mismatch = await accountServerTargetMismatch(params.context);
    if (mismatch) return mismatch;
    if (params.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    const boundHome = readVerifiedDaemonReplayHome(params.context) ?? serverIdentityId;
    const snapshot = boundHome ? undefined : await input.resolveServerFeaturesSnapshot?.();
    const homeIdentity = boundHome ?? (snapshot?.status === 'ready' && snapshot.provenance === 'authenticated'
      ? normalizeServerIdentityIdCapability(snapshot.features.capabilities.serverIdentity?.serverIdentityId)
      : undefined);
    if (!homeIdentity) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${params.actionId}` };
    if (params.homeId !== homeIdentity) return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
    if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
      return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
    }
    return null;
  };
  const resolveRequestHeaders = (params: Readonly<{
    context: ActionExecutorContext | undefined;
    effectActionId: string;
    method: string;
    path: string;
    body?: unknown;
  }>) => resolveExternalActionServerRequestHeaders({
    context: params.context,
    effectActionId: params.effectActionId,
    method: params.method,
    path: params.path,
    ...(params.body === undefined ? {} : { body: params.body }),
    daemonToken: input.token,
    serverIdentityId,
    ...(input.externalActionMachineRequestPrivateKey
      ? { privateKey: input.externalActionMachineRequestPrivateKey }
      : {}),
    ...(input.externalActionMachineInstallationId
      ? { installationId: input.externalActionMachineInstallationId }
      : {}),
  });
  const dispatchAccountServerActionHttpRequest = async (params: Readonly<{
    headers: Readonly<Record<string, string>>;
    method: string;
    path: string;
    body?: unknown;
    signal?: AbortSignal;
    sideEffectClass: ReturnType<typeof getActionSpec>['sideEffectClass'];
    replayAmbiguousOnce?: boolean;
    accept?: string;
    exactEndpointUrl?: string;
    timeoutMs?: number;
  }>): Promise<Readonly<{ ok: true; response: AxiosResponse<unknown> }> | ActionExecuteFailure> => {
    const mutation = params.sideEffectClass !== 'none' && params.sideEffectClass !== 'read';
    // An already-aborted signal proves this adapter has not handed request
    // bytes to Axios. After dispatch, cancellation cannot prove that a Home
    // mutation did not commit before the response was lost.
    if (params.signal?.aborted) {
      return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    }

    let requestIssued = false;
    const issueRequest = async (): Promise<Readonly<{ ok: true; response: AxiosResponse<unknown> }> | ActionExecuteFailure> => {
      const endpoint = params.exactEndpointUrl ?? serverHttpBaseUrl;
      const send = (timeout: number | undefined) => axios.request<unknown>({
        method: params.method,
        url: `${endpoint}${params.path}`,
        ...(params.exactEndpointUrl ? { maxRedirects: 0 } : {}),
        ...(params.body === undefined ? {} : { data: params.body }),
        headers: { ...params.headers, 'Content-Type': 'application/json', ...(params.accept ? { Accept: params.accept } : {}) },
        // The Action signal owns cancellation. Optional credential discovery
        // also uses the connected-services transport's existing read deadline.
        timeout: timeout ?? 0,
        ...(params.signal ? { signal: params.signal } : {}),
        validateStatus: () => true,
      });
      const response = mutation || /^(GET|HEAD)$/iu.test(params.method)
        ? await send(params.timeoutMs)
        : await readWithSessionStartHomeWait(endpoint, params, send);
      const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(response.status, response.data);
      return scopeDenial ?? { ok: true, response };
    };
    try {
      if (mutation) input.onRequestIssued?.();
      requestIssued = true;
      return await issueRequest();
    } catch (error) {
      if (error instanceof SignedHomeAuthorizationHttpError) return error.failure;
      const cancelled = params.signal?.aborted === true || axios.isCancel(error);
      const failure = classifyActionTransportFailure(error, { mutation, requestIssued, cancelled });
      if (!failure) throw error;
      if (cancelled) return failure === 'outcome_unknown'
        ? accountHttpTransportOutcomeUnknown(error) : { ok: false, errorCode: failure, error: failure };
      if (failure === 'outcome_unknown') {
        if (params.replayAmbiguousOnce) {
          try {
            // Public-link POST is value-idempotent. This reuses the one
            // materialized body so bearer and ciphertext bytes stay exact.
            return await issueRequest();
          } catch (replayError) {
            const failure = accountHttpTransportOutcomeUnknown(replayError);
            return replayError instanceof SignedHomeAuthorizationHttpError
              ? { ...failure, failureCause: replayError.failure.failureCause } : failure;
          }
        }
        return accountHttpTransportOutcomeUnknown(error);
      }
      return { ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' };
    }
  };
  const settleAccountServerActionHttpOutput = <TOutputSchema extends z.ZodMiniType>(params: Readonly<{
    data: unknown;
    outputSchema: TOutputSchema;
    sideEffectClass: ReturnType<typeof getActionSpec>['sideEffectClass'];
  }>): z.output<TOutputSchema> | ActionExecuteFailure => {
    try {
      return params.outputSchema.parse(params.data);
    } catch (error) {
      const mutation = params.sideEffectClass !== 'none' && params.sideEffectClass !== 'read';
      if (!mutation) throw error;
      // A 2xx response with an unusable acknowledgement cannot establish that
      // a Home mutation settled without committing its effect.
      return accountHttpOutcomeUnknown('acknowledgement_schema');
    }
  };
  const executeAccountSignInsAction = async <TOutputSchema extends z.ZodMiniType>(params: Readonly<{
    actionId: typeof ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1 | typeof ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1 | typeof ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1;
    actionInput: unknown;
    outputSchema: TOutputSchema;
    context: ActionExecutorContext;
    signal?: AbortSignal;
    includeCurrentSignInMachineAccess?: true;
  }>): Promise<z.output<TOutputSchema> | ActionExecuteFailure> => {
    const mismatch = await accountServerTargetMismatch(params.context);
    if (mismatch) return mismatch;
    const spec = getActionSpec(params.actionId);
    const { method, path: actionPath, body } = bindHomeDomainHttpRequestV1({
      transport: spec.serverTransport!,
      inputSchema: spec.inputSchema,
      input: params.actionInput,
    });
    const path = params.includeCurrentSignInMachineAccess ? `${actionPath}?includeCurrentSignInMachineAccess=1` : actionPath;
    const access = resolveRequestHeaders({ context: params.context, effectActionId: params.actionId, method, path, body });
    if (!access.ok) return externalActionHeaderRefusalFailure(access);
    const dispatch = await dispatchAccountServerActionHttpRequest({
      headers: access.headers, method, path, body, signal: params.signal, sideEffectClass: spec.sideEffectClass,
    });
    if (!dispatch.ok) return dispatch;
    const { response } = dispatch;
    if (response.status === 401) return projectUnsignedHomeAuthorizationHttpFailure(response.status);
    if (response.status === 403) {
      const code = readServerRefusalCode(response.data);
      return code ? { ok: false, errorCode: code, error: code, ...(code === 'present_user_required' ? { effectAttempted: false } : {}) }
        : projectUnsignedHomeAuthorizationHttpFailure(response.status);
    }
    if (response.status === 404) {
      const notFound = AccountSignInNotFoundSchema.safeParse(response.data);
      if (notFound.success) return { ok: false, errorCode: notFound.data.error, error: notFound.data.error };
    }
    if ([404, 405, 501].includes(response.status)) return { ok: false, errorCode: 'unsupported', error: 'unsupported' };
    if (response.status === 429) return { ok: false, errorCode: 'rate_limited', error: 'rate_limited' };
    if (response.status < 200 || response.status >= 300) {
      throw createHttpStatusError(response.status, 'Account device request failed', readServerRefusalCode(response.data) ?? undefined);
    }
    return settleAccountServerActionHttpOutput({
      data: response.data, outputSchema: params.outputSchema, sideEffectClass: spec.sideEffectClass,
    });
  };
  const readAccountApiTokenHttpFailure = (response: AxiosResponse<unknown>): ActionExecuteFailure | null => {
    if (response.status < 400) return null;
    const failure = AccountApiTokensServerErrorV1AnswerSchema.safeParse(response.data);
    if (failure.success) {
      return { ok: false, errorCode: failure.data.error,
        error: failure.data.error === 'api_token_required' ? 'This API token no longer exists.' : failure.data.error,
        ...(failure.data.error === 'present_user_required' ? { effectAttempted: false } : {}) };
    }
    if ([404, 405, 501].includes(response.status)) {
      return { ok: false, errorCode: 'unsupported', error: 'unsupported' };
    }
    if (isAuthenticationStatus(response.status)) {
      return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
    }
    if (response.status === 429) {
      return { ok: false, errorCode: 'rate_limited', error: 'rate_limited' };
    }
    return { ok: false, errorCode: 'api_token_operation_failed', error: 'api_token_operation_failed' };
  };
  const dispatchAccountApiTokenCreate = async (
    body: unknown,
    headers: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ) => {
    const { sideEffectClass } = getActionSpec('account.apiTokens.create');
    const dispatch = await dispatchAccountServerActionHttpRequest({
      headers,
      method: 'POST',
      path: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
      body,
      ...(signal ? { signal } : {}),
      sideEffectClass,
    });
    if (!dispatch.ok) return dispatch;
    return readAccountApiTokenHttpFailure(dispatch.response) ?? settleAccountServerActionHttpOutput({
      data: dispatch.response.data,
      outputSchema: AccountApiTokensCreateActionOutputV1Schema,
      sideEffectClass,
    });
  };
  type ApiTokenBodyPreparation<Body> = Readonly<{ ok: true; body: Body; assertCurrent: () => Promise<void> }>
    | Readonly<{ ok: false; errorCode: string; error: string }>;
  // Each Action prepares its own request body, as in prepareApiTokenDeploymentAuthoring.
  function prepareApiTokenBody(actionId: 'account.apiTokens.create', value: unknown, context: ActionExecutorContext):
    Promise<ApiTokenBodyPreparation<AccountApiTokensCreateHttpInputV1>>;
  function prepareApiTokenBody(actionId: 'account.apiTokens.update', value: unknown, context: ActionExecutorContext):
    Promise<ApiTokenBodyPreparation<AccountApiTokensUpdateHttpInputV1>>;
  async function prepareApiTokenBody(actionId: 'account.apiTokens.create' | 'account.apiTokens.update', value: unknown,
    context: ActionExecutorContext): Promise<ApiTokenBodyPreparation<AccountApiTokensCreateHttpInputV1 | AccountApiTokensUpdateHttpInputV1>> {
    try {
      const authored = actionId === 'account.apiTokens.create' ? AccountApiTokensCreateActionInputV1Schema.parse(value)
        : AccountApiTokensUpdateActionInputV1Schema.parse(value);
      const assertCurrent = async () => {
        context.signal?.throwIfAborted();
        if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
          throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
        }
      };
      await assertCurrent();
      if (authored.deployment) {
        if (!await accountOperandMatchesHome(authored.deployment.serverId, context)) {
          const mismatch = homeMismatch();
          throw Object.assign(new Error(mismatch.error), { code: mismatch.errorCode });
        }
      }
      const { prepareApiTokenDeploymentAuthoring } = await import('@happier-dev/protocol/actions/executor/workflowRunActions');
      const accountId = input.credentials?.token === input.token ? readAccountIdFromToken(input.token) : null;
      const prepared = await prepareApiTokenDeploymentAuthoring({ actionId, value: authored, context,
        host: { privateLabelPrepare: deps.privateLabelPrepare,
          ...(accountId ? { nativeAccount: { accountId, serverId,
            isCurrent: async () => { await assertCurrent(); return true; } } } : {}) } });
      const body = prepared.body.deployment && serverIdentityId
        ? { ...prepared.body, deployment: { ...prepared.body.deployment, serverId: serverIdentityId } } : prepared.body;
      return { ok: true as const, body, assertCurrent };
    } catch (error) {
      const failure = classifyHomeDomainHttpMutationFailureV1({ error, issued: false, aborted: context.signal?.aborted === true });
      const code = failure === 'cancelled' ? failure
        : error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'client_required';
      return { ok: false as const, errorCode: code, error: code };
    }
  }
  /** The profile as its owner opens it here, projected to the rules a token gets. */
  const prepareOwnApprovalProfileUpdate = async (kind: AccountApiTokenApprovalProfileUpdateV1['kind'], profileId: string,
    context: ActionExecutorContext, signal?: AbortSignal) => {
    const custody = await resolveAccountArtifactCustody(context);
    if (!custody.ok) return { custody: null, prepared: custody };
    const profile = profileId === READ_ONLY_APPROVAL_PROFILE_ID ? undefined
      : await runWithServerHttpBaseUrl(custody.endpoint, async () => {
        const { readCliSavedApprovalProfile } = await import('@/settings/actionsSettingsProvider');
        return readCliSavedApprovalProfile(custody.credentials, profileId, signal);
      });
    return { custody, prepared: prepareApiTokenApprovalProfileUpdateV1(kind, profileId, profile) };
  };
  /** Undefined when this computer can't prove it; a null proof when the current one of the Embed or limited token no longer counts. */
  const prepareEmbedSessionRecipientBinding = async (
    { tokenId, grant: chosen, profileUpdate }: AccountApiTokensUpdateHttpInputV1, context: ActionExecutorContext, signal?: AbortSignal,
  ): Promise<Pick<AccountApiTokensUpdateHttpInputV1, 'grant' | 'embedSessionRecipientBinding' | 'oauthEncryptedContentProof'> | undefined> => {
    const credentials = input.credentials?.token === input.token ? input.credentials : undefined;
    if (!credentials || !serverIdentityId || credentials.requesterSessionCredentialScope) return undefined;
    const [{ readAccountE2eeCustody }, { resolveCliAccountScopedCryptoMaterial }] = await Promise.all([
      import('@/persistence'), import('@/auth/accountScopedCryptoMaterial'),
    ]);
    if (readAccountE2eeCustody(credentials) !== 'active') return undefined;
    const accountId = readAccountIdFromToken(input.token);
    const contentRoot = resolveCliAccountScopedCryptoMaterial(credentials, 'exclude')?.contentRoot;
    if (!accountId || !contentRoot) return undefined;
    const listed = await deps.accountApiTokensListAction!({ input: { tokenId }, context, ...(signal ? { signal } : {}) });
    const parsed = AccountApiTokensListActionOutputV1Schema.safeParse(listed);
    const embed = parsed.success ? parsed.data.tokens.find(token => token.tokenId === tokenId) : undefined;
    if (!embed) return undefined;
    if (profileUpdate && embed.grant.oauth) {
      const { renewRemoteAssistantProfileProofV2 } = await import('@happier-dev/protocol/crypto/remoteAssistantConsentProof');
      const proof = await renewRemoteAssistantProfileProofV2({ accountContentRoot: contentRoot, serverIdentityId,
        tokenId, accountId, grant: embed.grant }, profileUpdate);
      return proof ? { oauthEncryptedContentProof: proof } : undefined;
    }
    if (!embed.embedSessionRecipient) return undefined;
    // The statement of a limited token or Embed names all its rules and the person's own computers.
    const [{ readChosenApiTokenGrantV2, renewEmbedSessionRecipientBindingV2, verifyEmbedSessionRecipientBindingV2 }, { readOwnMachineRecipientV1 },
      { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 }, { getRandomBytes }] = await Promise.all([
      import('@happier-dev/protocol/embed/embedSessionRecipientBindingV2'), import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1'),
      import('@happier-dev/protocol/machines/machineReadBatchV1'), import('@/api/encryption')]);
    const read = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
      const headers = resolveRequestHeaders({ context, effectActionId: 'account.apiTokens.update', method, path, ...(body ? { body } : {}) });
      const answer = headers.ok ? await dispatchAccountServerActionHttpRequest({ headers: headers.headers, method, path, sideEffectClass: 'read',
        ...(body ? { body, accept: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } : {}), ...(signal ? { signal } : {}) }) : headers;
      return answer.ok && 'response' in answer && answer.response.status === 200 ? answer.response.data : null;
    };
    // The list doesn't carry the computers' keys. A read of chosen computers does.
    const owned = z.array(z.object({ id: z.string() })).safeParse(await read('GET', '/v1/machines'));
    if (!owned.success) return undefined;
    const machines = owned.data.length === 0 ? null : machineBatchAnswer.safeParse(
      await read('POST', '/v1/machines/read-batch', { machineIds: owned.data.map(({ id }) => id) }));
    if (machines && !machines.success) return undefined;
    const computers = (machines?.data.results ?? []).flatMap(row => {
      if (row.status !== 'found') return [];
      const recipient = readOwnMachineRecipientV1({ homeId: serverIdentityId, accountId, contentRoot, machine: row.machine });
      if (!recipient) return [];
      const { machineId, installationId, installationXWingPublicKey } = recipient;
      return [{ machineId, installationId, installationXWingPublicKey }];
    });
    const { binding } = embed.embedSessionRecipient;
    const expected = { homeId: serverIdentityId, accountId, tokenId };
    // Choosing a profile changes only its part of what the person signed before.
    const stated = chosen ? null : await verifyEmbedSessionRecipientBindingV2({ binding, contentRoot, expected });
    const changed = chosen ?? (stated && profileUpdate ? { ...readChosenApiTokenGrantV2(stated), approvalProfile: profileUpdate.binding } : undefined);
    const grant = changed && await resolveOwnApiTokenGrantV1(changed, async profileId => profileUpdate
      ? { ok: true, update: profileUpdate }
      : (await prepareOwnApprovalProfileUpdate('retry', profileId, context, signal)).prepared);
    // A computer's own sign-in may only choose the profile, so that choice goes with its proof.
    return grant ? { ...(chosen ? { grant } : {}), embedSessionRecipientBinding: await renewEmbedSessionRecipientBindingV2({ binding, grant, computers, contentRoot, expected, randomBytes: getRandomBytes,
      ...(chosen ? { editedFrom: embed } : {}) }) }
      : undefined;
  };
  const readProjectedPrices = async (selection: UsageModelPriceReadInput, context: ActionExecutorContext): Promise<UsageModelPriceReadResult | ActionExecuteFailure> => {
    const failure = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });
    const signed = context.externalActionExecutionAuthorization;
    const original = context.originalActionEnvelope;
    if (signed && original?.v !== 1) {
      // The Home cannot project a selection carried in the original protected envelope.
      const catalog = await readPrices(false, context);
      if ('ok' in catalog) return catalog;
      const { projectUsageModelPriceDelivery } = await import('@happier-dev/protocol/usage/usageModelPriceDelivery');
      return projectUsageModelPriceDelivery(catalog, selection);
    }
    const admissionFailure = await admitUsageAccountRead(context);
    if (admissionFailure) return admissionFailure;
    const actionId = USAGE_PRICE_ACTION_IDS.get;
    const path = `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${encodeURIComponent(actionId)}`;
    const body = signed && original?.v === 1 ? original : { v: 1 as const, requestId: context.actionRequestId ?? undefined, input: selection };
    const externalActionTarget = context.externalActionTarget
      ?? (signed && readRetainedVerifiedExternalActionRequester(signed)?.authorization.binding.target);
    const authorization = resolveRequestHeaders({ context: { ...context, externalActionTarget }, effectActionId: actionId, method: 'POST', path, body });
    if (!authorization.ok) return externalActionHeaderRefusalFailure(authorization);
    const dispatched = await dispatchAccountServerActionHttpRequest({ headers: authorization.headers,
      method: 'POST', path, body, signal: context.signal, sideEffectClass: 'read' });
    if (!dispatched.ok) return dispatched;
    if (context.signal?.aborted) return failure('cancelled');
    if (input.isCredentialCurrent && !await input.isCredentialCurrent()) return failure('credential_scope_retired');
    if (dispatched.response.status >= 400) {
      const { refusal, kind, errorCode } = classifyUsageHomeHttpFailure(dispatched.response.status, dispatched.response.data);
      return refusal ?? (kind === 'auth' ? homeAuthenticationRefused() : failure(errorCode ?? 'usage_prices_read_failed'));
    }
    const parsed = ExternalActionResponseEnvelopeV1Schema.safeParse(dispatched.response.data);
    if (!parsed.success || parsed.data.actionId !== actionId || parsed.data.requestId !== body.requestId) {
      return failure('usage_price_catalog_invalid');
    }
    if (!parsed.data.execution.ok) return parsed.data.execution;
    const { UsageModelPriceReadResultSchema } = await import('@happier-dev/protocol/usage/usageModelPriceDelivery');
    const result = UsageModelPriceReadResultSchema.safeParse(parsed.data.execution.result);
    return result.success ? result.data : failure('usage_price_catalog_invalid');
  };
  const readPrices = async (refresh: boolean, context: ActionExecutorContext) => {
    const failure = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });
    const mismatch = await accountServerTargetMismatch(context);
    if (mismatch) return mismatch;
    if (context.signal?.aborted) return failure('cancelled');
    if (input.isCredentialCurrent && !await input.isCredentialCurrent()) return failure('credential_scope_retired');
    const actionId = refresh ? USAGE_PRICE_ACTION_IDS.refresh : USAGE_PRICE_ACTION_IDS.get;
    const spec = getActionSpec(actionId);
    const { path, method, body } = bindHomeDomainHttpRequestV1({ transport: spec.serverTransport!, inputSchema: spec.inputSchema, input: {} });
    const authorization = resolveRequestHeaders({ context, effectActionId: actionId, method, path, body });
    if (!authorization.ok) return externalActionHeaderRefusalFailure(authorization);
    const sideEffectClass = spec.sideEffectClass;
    const dispatched = await dispatchAccountServerActionHttpRequest({ headers: authorization.headers, method, path, body,
      signal: context.signal, sideEffectClass });
    if (!dispatched.ok) return dispatched;
    if (context.signal?.aborted) return failure(refresh ? 'outcome_unknown' : 'cancelled');
    if (input.isCredentialCurrent && !await input.isCredentialCurrent()) return failure('credential_scope_retired');
    if (dispatched.response.status >= 400) {
      const { refusal, kind, errorCode } = classifyUsageHomeHttpFailure(dispatched.response.status, dispatched.response.data);
      return refusal ?? (kind === 'auth' ? homeAuthenticationRefused() : failure(errorCode ?? 'usage_prices_read_failed'));
    }
    const { UsageModelPriceCatalogAnswerSchema } = await import('@happier-dev/protocol/usage/usageModelPriceSchemas');
    const parsed = UsageModelPriceCatalogAnswerSchema.safeParse(dispatched.response.data);
    return parsed.success ? parsed.data : failure(refresh ? 'outcome_unknown' : 'usage_price_catalog_invalid');
  };
  const admitUsageAccountRead = async (context: ActionExecutorContext): Promise<ActionExecuteFailure | null> => {
    const mismatch = await accountServerTargetMismatch(context);
    if (mismatch) return mismatch;
    if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
      return { ok: false, errorCode: 'credential_scope_retired', error: 'credential_scope_retired' };
    }
    return null;
  };
  const readWorkSpendingReports = async (leadSessionIds: readonly string[], context: ActionExecutorContext) =>
    runWithServerHttpBaseUrl(serverHttpBaseUrl, () => Promise.all(leadSessionIds.flatMap(underSessionId =>
      (['active', 'archived'] as const).map(async storage => {
        const members: WorkSpendingLimitCheckInputV1['members'][number][] = [];
        try {
          const page = await fetchSessionListQueryPage({
            token: credentials.token,
            query: { v: 1, storage, includeInactive: true, scope: 'all_accessible', attention: 'any',
              audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
              underSessionId, limit: SESSION_LIST_PAGE_MAX_LIMIT },
            ...(context.signal ? { signal: context.signal } : {}),
          });
          let incomplete = page.hasNext || (page.metadataUpgradeRequiredCount ?? 0) > 0
            || page.membershipUnavailableReason !== undefined;
          for (const session of page.sessions) {
            if (session.effectiveAccess.level === 'owner') members.push({ kind: 'session', sessionId: session.id });
            else incomplete = true;
          }
          return { members, incomplete };
        } catch {
          context.signal?.throwIfAborted();
          return { members, incomplete: true };
        }
      }))));
  const createQuotaReader = (requirePublishedQuotaSource?: true, quotaAccountRead?: ReturnType<
    typeof import('@/session/actions/connectedServiceActionDeps')['createCliConnectedServiceQuotaAccountRead']>,
    readCredentials = credentials,
  ) => {
    let quotaAction: Promise<ReturnType<typeof import('@/session/actions/connectedServiceActionDeps')['createCliConnectedServiceAction']>> | undefined;
    return async (
      request: Parameters<NonNullable<NonNullable<ActionExecutorDeps['usageActions']>['readQuota']>>[0], context: ActionExecutorContext,
      head?: PromiseSettledResult<import('./client/qualifiedConnectedAccountApi').QualifiedProviderAccountUsageHeadV4>,
      readPendingResetStarts?: import('@/usage/readCliUsageQuota').CliUsagePendingResetStartsReader,
    ): ReturnType<NonNullable<NonNullable<ActionExecutorDeps['usageActions']>['readQuota']>> => {
        const failure = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });
        try {
          context.signal?.throwIfAborted();
          if (head?.status === 'rejected') throw head.reason;
          const runQuota = await (quotaAction ??= import('@/session/actions/connectedServiceActionDeps').then(({ createCliConnectedServiceAction }) => createCliConnectedServiceAction({
            ...(requirePublishedQuotaSource ? { requirePublishedQuotaSource } : {}),
            ...(quotaAccountRead ? { quotaAccountRead } : {}),
            credentials: readCredentials,
            serverId, serverHttpBaseUrl,
            resolveHeaders: (caller, actionId, read) => {
              const authorization = resolveRequestHeaders({ context: caller, effectActionId: actionId, ...read });
              return requireExternalActionHeaders(authorization);
            },
            // This adapter invokes only quota.get, which has no Machine-control effect.
            callMachineAction: async () => { throw new Error('usage_quota_read_has_no_machine_effect'); },
          })));
          const result = await runQuota({ actionId: CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1, input: request, context,
            ...(head ? { quotaHead: head.value } : {}), ...(readPendingResetStarts === undefined ? {} : { readPendingResetStarts }),
            ...(context.signal ? { signal: context.signal } : {}) });
          context.signal?.throwIfAborted();
          if (typeof result === 'object' && result !== null && 'ok' in result) {
            const refused = ActionExecuteFailureAnswerSchema.safeParse(result);
            if (refused.success) return refused.data;
          }
          const parsed = ConnectedServiceQuotaGetResultV1Schema.safeParse(result);
          return parsed.success ? parsed.data : failure('usage_quota_result_invalid');
        } catch (error) {
          if (context.signal?.aborted || axios.isCancel(error)) return failure('cancelled');
          const typedFailure = parseActionExecuteFailure(error);
          if (typedFailure?.errorCode === 'scope-retired') return failure('credential_scope_retired');
          if (typedFailure) return typedFailure;
          if (isAuthenticationError(error)) return homeAuthenticationRefused();
          if (error instanceof QualifiedProviderAccountUsageOwnershipError) return failure(error.code);
          return failure('usage_quota_read_failed');
        }
      };
  };
  const coachSuppressions = (context: ActionExecutorContext,
    effectActionId = context.externalActionExecutionAuthorization?.binding.actionId ?? USAGE_COACH_DISMISS_ACTION_ID,
    readStorage?: Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>>,
    readCredentials = credentials): UsageCoachSuppressionPort => {
    const open = async () => {
      const { createUsageCoachSuppressionPort, USAGE_COACH_SUPPRESSIONS_KV_KEY } =
        await import('@happier-dev/protocol/usage/coach/coachActions');
      return createUsageCoachSuppressionPort({
        transport: createCliAccountKvJsonTransport({ credentials: readCredentials, key: USAGE_COACH_SUPPRESSIONS_KV_KEY, serverBaseUrl: serverHttpBaseUrl,
          signal: context.signal, readStorage, resolveAuthorizationHeaders: request => {
            const authorization = resolveRequestHeaders({ context, effectActionId, ...request });
            return requireExternalActionHeaders(authorization);
          } }),
      });
    };
    return { read: async () => (await open()).read(), edit: async request => (await open()).edit(request) };
  };
  const standaloneQuotaRead = createQuotaReader();
  let historyPort = input.usageHistoryPort;
  const openPrivateLabel = createCliPrivateLabelActionOpener(credentials);
  const resolveAccountArtifactCustody = async (context: ActionExecutorContext) => {
    const authorization = context.externalActionExecutionAuthorization;
    if (!authorization) return { ok: true as const, credentials, accountId: readAccountIdFromToken(credentials.token),
      endpoint: serverHttpBaseUrl, isCurrent: input.isCredentialCurrent };
    if ('credentialId' in authorization.binding) {
      // An API token carries its Account content in its own admitted projection.
      const content = requireSignedRequesterAccountContentCredentials(authorization);
      if (content.ok) return { ok: true as const, credentials: content.credentials,
        accountId: authorization.binding.accountId, endpoint: serverHttpBaseUrl };
    }
    const requester = readRequesterAccountActionTransportContext(authorization);
    if (!requester || readAccountIdFromToken(requester.credentials.token) !== authorization.binding.accountId) {
      return externalActionHeaderRefusalFailure(refuseExternalActionHeaders('requester_account_custody_mismatch', authorization.binding.requestId));
    }
    if (!await requester.isCurrent()) {
      return { ok: false as const, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
    }
    return { ok: true as const, credentials: requester.credentials, accountId: authorization.binding.accountId,
      endpoint: requester.serverHttpBaseUrl };
  };
  const dispatchAccountApiTokenUpdate = async (
    effectActionId: typeof ACCOUNT_API_TOKENS_APPROVAL_PROFILE_BIND_ACTION_ID_V1
      | typeof ACCOUNT_API_TOKENS_APPROVAL_PROFILE_RETRY_ACTION_ID_V1 | 'account.apiTokens.update',
    body: AccountApiTokensUpdateHttpInputV1,
    context: ActionExecutorContext,
    signal: AbortSignal | undefined,
    assertCurrent: () => void | Promise<void>,
  ) => {
    const { sideEffectClass } = getActionSpec(effectActionId);
    const path = ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1;
    const requestHeaders = resolveRequestHeaders({ context, effectActionId, method: 'POST', path, body });
    if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
    await assertCurrent();
    const dispatch = await dispatchAccountServerActionHttpRequest({
      headers: requestHeaders.headers, method: 'POST', path, body,
      ...(signal ? { signal } : {}), sideEffectClass,
    });
    if (!dispatch.ok) return dispatch;
    return readAccountApiTokenHttpFailure(dispatch.response) ?? settleAccountServerActionHttpOutput({
      data: dispatch.response.data, outputSchema: AccountApiTokensUpdateActionOutputV1Schema, sideEffectClass,
    });
  };
  /** An Embed's changed targets or a limited token's changed rules need the owner's proof, which only a computer holding the content root can make. */
  const updateAccountApiToken: typeof dispatchAccountApiTokenUpdate = async (effectActionId, body, context, signal, assertCurrent) => {
    const send = (change: AccountApiTokensUpdateHttpInputV1) => dispatchAccountApiTokenUpdate(effectActionId, change, context, signal, assertCurrent);
    const isRefused = (result: Awaited<ReturnType<typeof send>>) => 'errorCode' in result && result.errorCode === EMBED_SESSION_BINDING_REQUIRED_ERROR;
    if (body.profileUpdate) {
      const proof = await prepareEmbedSessionRecipientBinding(body, context, signal);
      return await send({ ...body, ...proof });
    }
    let result = await send(body);
    if (body.grant && (isRefused(result) || 'apiToken' in result && !isApiTokenStatementCurrentV2(result.apiToken))) {
      const proof = await prepareEmbedSessionRecipientBinding(body, context, signal);
      if (proof) result = await send({ ...body, ...proof });
    }
    return 'errorCode' in result && isRefused(result)
      ? { ...result, error: `${result.errorCode}: make this change in the Happier app, or on a computer signed in with your recovery key.` } : result;
  };
  const openShareRecord = async (actionId: ActionId, key: string, context: ActionExecutorContext) => {
    // Work received for somebody else on this computer never writes this Account's record.
    if (resolveReceivedSessionRequester(context) !== null) return { mode: 'needs_key' as const };
    const accountId = readAccountIdFromToken(credentials.token);
    const requesterAccountId = context.externalActionExecutionAuthorization?.binding.accountId;
    if (!accountId || requesterAccountId && requesterAccountId !== accountId) return { mode: 'needs_key' as const };
    const resolveAuthorizationHeaders = (request: Readonly<{ method: 'GET' | 'POST'; path: string; body?: unknown }>) =>
      requireExternalActionHeaders(resolveRequestHeaders({ context, effectActionId: actionId, ...request }));
    const { openShareRecordForPress } = await import('@/api/client/readShareRecord');
    const record = await openShareRecordForPress({ credentials, serverBaseUrl: serverHttpBaseUrl, signal: context.signal, resolveAuthorizationHeaders }, key);
    return record.mode === 'e2ee' ? { ...record, accountId } : record;
  };
  const deps: AccountServerActionDepsWithWorkSpendingLimitV1 = {
    teamCredentialShareRecord: async ({ actionId }, context) => {
      const { createTeamCredentialShareStoreV1, TEAM_CREDENTIAL_SHARES_KV_KEY_V1 } =
        await import('@happier-dev/protocol/teams/credentials/shareRecordV1');
      const record = await openShareRecord(actionId, TEAM_CREDENTIAL_SHARES_KV_KEY_V1, context);
      return record.mode === 'e2ee' ? { mode: 'e2ee', accountId: record.accountId, store: createTeamCredentialShareStoreV1(record.transport) } : record;
    },
    itemShareRecord: async ({ actionId, itemKind }, context) => {
      const { buildItemSharesKvKeyV1, createItemShareStoreV1 } = await import('@happier-dev/protocol/teams/itemShareRecordV1');
      const record = await openShareRecord(actionId, buildItemSharesKvKeyV1(itemKind), context);
      return record.mode === 'e2ee' ? { mode: 'e2ee', accountId: record.accountId, store: createItemShareStoreV1(itemKind, record.transport) } : record;
    },
    prepareSavedSecretGrantRecipients: async (receipt, context) => {
      const { credentials: requesterCredentials, operation } = resolveRequesterSavedSecretActionCustody({
        authorization: context.externalActionExecutionAuthorization, credentials, operationContext: input.savedSecretOperationContext,
      });
      const { prepareSavedSecretGrantRecipientsForOperation } = await import('@/settings/secrets/personalSavedSecretActionHost');
      return prepareSavedSecretGrantRecipientsForOperation({ ...receipt, credentials: requesterCredentials,
        operationContext: operation, serverHttpBaseUrl, isCredentialCurrent: input.isCredentialCurrent, signal: context.signal });
    },
    privateLabelPrepare: async (request, context) => {
      const mismatch = await accountServerTargetMismatch(context);
      if (mismatch) throw Object.assign(new Error(mismatch.errorCode), { code: mismatch.errorCode });
      const poolLabel = request.actionId === MACHINE_POOL_CREATE_ACTION_ID_V1 || request.actionId === MACHINE_POOL_UPDATE_ACTION_ID_V1;
      const savedSecret = poolLabel ? null : resolveRequesterSavedSecretActionCustody({
        authorization: context.externalActionExecutionAuthorization, credentials,
      });
      const custody = savedSecret
        ? { ok: true as const, credentials: savedSecret.credentials, accountId: readAccountIdFromToken(savedSecret.credentials.token),
          endpoint: savedSecret.operation?.serverHttpBaseUrl ?? serverHttpBaseUrl }
        : await resolveAccountArtifactCustody(context);
      if (!custody.ok) throw createActionExecuteFailureError(custody);
      const effectActionId = request.actionId;
      const currentnessHeaders = requireExternalActionHeaders(resolveRequestHeaders({ context, effectActionId,
        method: 'GET', path: '/v1/account/encryption/currentness' }));
      const { endpoint } = custody;
      const storage = await resolveCliAccountContentStorageContext({ credentials: custody.credentials, serverBaseUrl: endpoint,
        authorizationHeaders: currentnessHeaders, ...(request.signal ? { signal: request.signal } : {}) });
      const path = storage.mode === 'e2ee' ? PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH : PRIVATE_LABEL_RECIPIENT_CENSUS_PATH;
      const body = { owner: request.owner };
      const authorizationHeaders = requireExternalActionHeaders(resolveRequestHeaders({ context, effectActionId,
        method: 'POST', path, body }));
      try {
        return await prepareCliPrivateLabels({ endpoint, token: custody.credentials.token, accountMode: storage.mode,
          accountId: custody.accountId,
          readXWingPublicKey: () => readOwnAccountXWingPublicKey(custody.credentials),
          homeId: readVerifiedDaemonReplayHome(context) ?? serverIdentityId,
          recipientCensusPath: path, authorizationHeaders, owner: request.owner, labels: request.labels,
          ...(request.signal ? { signal: request.signal } : {}) });
      } catch (error) {
        if (error instanceof SignedHomeAuthorizationHttpError) throw createActionExecuteFailureError(error.failure);
        if (!(error instanceof CliPrivateLabelError)) throw error;
        throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: error.message, effectAttempted: false });
      }
    },
    privateLabelOpen: async (request, context) => {
      if (await accountServerTargetMismatch(context)) return null;
      if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
        throw Object.assign(new Error('The Account credential is no longer current.'), { code: 'action_account_scope_changed' });
      }
      return await openPrivateLabel(request, context);
    },
    usageActions: {
      checkWorkSpendingLimitV1: async (check, context) => {
        if ('scheduleClaim' in check) {
          return await scheduledWorkSpendingLimitUsageActions.checkWorkSpendingLimitV1(check, context);
        }
        const { leadSessionIds = [], requester } = check;
        context.signal?.throwIfAborted();
        // Usage opens Account Settings with this host's sign-in. An invocation-scoped
        // credential has its own effect authorization and cannot borrow that custody.
        if (context.externalActionExecutionAuthorization || context.externalActionCredential
          || credentials.requesterSessionCredentialScope
          || readAccountIdFromToken(credentials.token) !== requester.accountId
          || (context.runtimeAccountId !== undefined && context.runtimeAccountId !== requester.accountId)
          || isFromAnotherPersonV1(context.actionRequestAttributionV1, requester.accountId)
          || !await accountOperandMatchesHome(requester.serverId, context)) {
          return { status: 'limit_not_known_here' };
        }
        if (leadSessionIds.length > 0 && await admitUsageAccountRead(context)) {
          context.signal?.throwIfAborted();
          return { status: 'limit_not_known_here' };
        }
        const pages = await readWorkSpendingReports(leadSessionIds, context);
        return checkWorkSpendingLimitV1({ ...check, members: [...check.members, ...pages.flatMap(page => page.members)],
          omitsOtherAccounts: check.omitsOtherAccounts || pages.some(page => page.incomplete) }, request => deps.usageActions.query(request, context), context.signal);
      },
      coachSuppressions,
      history: async (request, context) => {
        const refusal = await admitUsageAccountRead(context);
        if (refusal) return refusal;
        const authorization = context.externalActionExecutionAuthorization;
        const requester = readRequesterAccountActionTransportContext(authorization);
        if (authorization && (!requester || readAccountIdFromToken(requester.credentials.token) !== authorization.binding.accountId)) {
          return externalActionHeaderRefusalFailure(refuseExternalActionHeaders('requester_account_custody_mismatch', authorization.binding.requestId));
        }
        if (!authorization && context.externalActionCredential) return externalTransportUnsupported(context);
        if (!historyPort) {
          const { createCliUsageHistoryPort } = await import('@/usage/readCliUsageHistory');
          historyPort ??= createCliUsageHistoryPort();
        }
        return await historyPort(request, context, {
          scope: authorization?.binding.accountId ?? readAccountIdFromToken(credentials.token) ?? '',
          credentials: requester?.credentials ?? credentials,
          serverUrl: requester?.serverHttpBaseUrl ?? serverHttpBaseUrl,
          headers: operation => requireExternalActionHeaders(resolveRequestHeaders({
            ...operation, context, effectActionId: USAGE_HISTORY_ACTION_IDS.read,
          })),
        });
      },
      // Calendar export reads recorded limits only; waiting work has no place in it.
      readQuota: async (request, context) => {
        const admissionFailure = await admitUsageAccountRead(context);
        if (admissionFailure) return admissionFailure;
        const authorization = context.externalActionExecutionAuthorization;
        if (!authorization) return await standaloneQuotaRead(request, context, undefined, false);
        const requester = requireSignedRequesterAccountContentCredentials(authorization);
        if (!requester.ok) return requester;
        return await createQuotaReader(undefined, undefined, requester.credentials)(request, context, undefined, false);
      },
      readPublicProfile: async (context) => {
        const failure = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });
        const mismatch = await accountServerTargetMismatch(context);
        if (mismatch) return mismatch;
        if (context.signal?.aborted) return failure('cancelled');
        if (input.isCredentialCurrent && !await input.isCredentialCurrent()) return failure('credential_scope_retired');
        const effectActionId = context.externalActionExecutionAuthorization?.binding.actionId ?? USAGE_PUBLIC_RECAP_ACTION_IDS.compose;
        // Only the captured recap invocation may consume this Account-scoped
        // current view. Neither a caller handle nor a caller public DTO is accepted.
        if (!isUsagePublicRecapActionIdV1(effectActionId)) {
          return externalTransportUnsupported(context);
        }
        const path = '/v1/account/public-profile/view';
        const authorization = resolveRequestHeaders({ context, effectActionId, method: 'GET', path });
        if (!authorization.ok) return externalActionHeaderRefusalFailure(authorization);
        const dispatched = await dispatchAccountServerActionHttpRequest({ headers: authorization.headers,
          method: 'GET', path, signal: context.signal, sideEffectClass: 'read' });
        if (context.signal?.aborted) return failure('cancelled');
        if (input.isCredentialCurrent && !await input.isCredentialCurrent()) return failure('credential_scope_retired');
        if (!dispatched.ok) return dispatched;
        if (dispatched.response.status < 200 || dispatched.response.status >= 300) {
          const { refusal, kind, errorCode } = classifyUsageHomeHttpFailure(dispatched.response.status, dispatched.response.data);
          if (refusal) return refusal;
          if (kind === 'auth') return homeAuthenticationRefused();
          if (errorCode === 'unsupported') return { kind: 'unavailable' };
          return failure(errorCode ?? 'public_profile_read_failed');
        }
        const parsed = PublicProfileReadResultV1Schema.safeParse(dispatched.response.data);
        return parsed.success ? parsed.data : failure('public_profile_read_invalid');
      },
      prices: {
        get: readProjectedPrices,
        refresh: context => readPrices(true, context),
      },
      query: async (request, callerContext, readChild) => {
        const admissionFailure = await admitUsageAccountRead(callerContext);
        if (admissionFailure) return admissionFailure;
        const authorization = callerContext.externalActionExecutionAuthorization;
        const signedCoachRead = callerContext.usageQueryReadiness === 'coach_evidence'
          && authorization?.binding.actionId === USAGE_COACH_APPLY_ACTION_ID ? authorization : undefined;
        const coachCustody = signedCoachRead && requireSignedRequesterAccountContentCredentials(signedCoachRead);
        if (coachCustody && !coachCustody.ok) return coachCustody;
        const queryCredentials = coachCustody?.credentials ?? credentials;
        const lifetime = new AbortController();
        const signal = callerContext.signal ? AbortSignal.any([callerContext.signal, lifetime.signal]) : lifetime.signal;
        const context = { ...callerContext, signal };
        try {
          const [{ resolveUsagePageAggregation, resolveUsagePageAccountingReads, resolveUsageQuotaPageAggregation,
            readUsageSharedQuotaByQuery, mergeUsageSharedQuota,
            USAGE_COACH_PREFERENCES_READ_SOURCE }, { getUsageQueryKey, usageQueryToAnalyticsRequest },
            { readUsageAccountingSnapshots }, { readUsageAppCallsAccounting, readUsageAppCallsEnvironmentIds }] = await Promise.all([
            import('@happier-dev/protocol/usage/resolveUsagePageAggregation'),
            import('@happier-dev/protocol/inputs/usageQuery'), import('./usageAccountingReads'), import('@happier-dev/plugin-sdk/usage'),
          ]);
          const accountingNowMs = Date.now();
          const appEnvironments = (query: (typeof request.queries)[number]) => readUsageAppCallsEnvironmentIds(query.sources);
          const reads = resolveUsagePageAccountingReads(request.queries, accountingNowMs);
          const accountingReads = reads.filter(({ query }) => !appEnvironments(query));
          const appReads = reads.flatMap(plan => {
            const environmentIds = appEnvironments(plan.query);
            return environmentIds ? [{ ...plan, environmentIds }] : [];
          });
          const read = async (path: string) => {
            context.signal?.throwIfAborted();
            const authorization = resolveRequestHeaders({ context, effectActionId: USAGE_QUERY_ACTION_ID_V1, method: 'GET', path });
            if (!authorization.ok) throw Object.assign(new Error('Action authorization unavailable'), { code: 'action_authorization_unavailable' });
            const result = await dispatchAccountServerActionHttpRequest({ headers: authorization.headers, method: 'GET', path,
              signal: context.signal, sideEffectClass: 'read' });
            context.signal?.throwIfAborted();
            if (!result.ok) throw createActionExecuteFailureError(result);
            const { status, data } = result.response;
            if (status >= 400) {
              const { refusal, errorCode } = classifyUsageHomeHttpFailure(status, data);
              if (refusal) throw createActionExecuteFailureError(refusal);
              throw Object.assign(new Error('Usage source unavailable'), { code: errorCode ?? 'read_failed', status });
            }
            return data;
          };
          const settleRead = <T>(read: Promise<T>) => read.then(value => ({ ok: true as const, value }),
            error => ({ ok: false as const, error }));
          const userQueries = request.queries.filter(query => !appEnvironments(query));
          const poolQueries = userQueries.filter(query => query.includeQuota !== false);
          const needsSettings = poolQueries.length > 0
            || reads.some(({ query }) => query.population !== 'public_eligible_personal');
          const profileRead = poolQueries.length > 0
            ? settleRead(read(bindHomeDomainActionHttpRequestV1('account.profile.get', {}).path).then(accountProfileAnswer.parse))
            : undefined;
          const storageRead = needsSettings ? settleRead((async () => {
            context.signal?.throwIfAborted();
            const authorization = resolveRequestHeaders({ context, effectActionId: USAGE_QUERY_ACTION_ID_V1, method: 'GET', path: '/v1/account/encryption/currentness' });
            if (!authorization.ok) throw Object.assign(new Error('Action authorization unavailable'), { code: 'action_authorization_unavailable' });
            return await resolveCliAccountContentStorageContext({ credentials: queryCredentials, serverBaseUrl: serverHttpBaseUrl,
              authorizationHeaders: authorization.headers, signal: context.signal, usage: 'identity' });
          })()) : undefined;
          const activeSettings = storageRead && !context.externalActionCredential && !context.externalActionExecutionAuthorization
            && serverId === configuration.activeServerId && normalizeServerHttpBaseUrl(serverHttpBaseUrl) === resolveActiveHomeHttpBaseUrl()
            ? getActiveAccountSettingsSnapshot() : null;
          const reusableSettings = activeSettings?.source === 'network' && activeSettings.rawSettings
            && activeSettings.scopeKey === resolveAccountSettingsScopeKey(credentials)
            && sameAccountSettingsReadCustody(activeSettings, readAccountSettingsSecretReadCustody(credentials))
            ? { raw: activeSettings.rawSettings, version: activeSettings.settingsVersion } : undefined;
          const fetchSettings = () => read('/v2/account/settings').then(accountSettingsV2Answer.parse);
          const rawSettingsRead = storageRead && !reusableSettings ? settleRead(fetchSettings()) : undefined;
          const settingsRead = storageRead ? settleRead(storageRead.then(async result => {
            if (!result.ok) throw result.error;
            const storage = result.value;
            if (reusableSettings && reusableSettings.version === storage.settingsVersion
              && activeSettings?.settingsCurrentContentFingerprint === fingerprintAccountSettingsContentRoot(storage.material)) {
              return { storage, settings: reusableSettings, parsedSettings: accountSettingsParse(reusableSettings.raw) };
            }
            const settings = await readAccountSettingsV2Raw({ credentials: queryCredentials, signal: context.signal, deps: {
              resolveAccountSettingsWriteAuthority: async () => ({ mode: storage.mode, writePolicy: storage.admittedWritePolicy,
                material: storage.material, readPredecessorHistory: storage.readPredecessorHistory }),
              fetchSettings: async () => {
                if (!rawSettingsRead) return fetchSettings();
                const raw = await rawSettingsRead;
                if (!raw.ok) throw raw.error;
                return raw.value;
              },
            } });
            context.signal?.throwIfAborted();
            return { storage, settings, parsedSettings: accountSettingsParse(settings.raw) };
          })) : undefined;
          const snapshotsRead = (async () => {
            // A selected Project asks for every key its usage may carry (owner 11-08), from one census read. Without the
            // census (an external read principal, or the read failing) the Project's anchor alone.
            const selectedProjects = accountingReads.flatMap(({ query }) => query.projects);
            let projectScopeKeys: ReturnType<typeof createProjectScopeKeyLookupV1> | undefined;
            if (selectedProjects.length > 0
              && !context?.externalActionCredential && !context?.externalActionExecutionAuthorization) {
              const homeId = serverIdentityId ?? serverId;
              try {
                const observation = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readProjectAccountRowsObservation({
                  credentials, serverId: homeId, signal: context?.signal, selection: { kinds: ['workspace-ref'] } }));
                projectScopeKeys = createProjectScopeKeyLookupV1(homeId, selectedProjects, observation.snapshot.workspaceRefs);
              } catch {
                context?.signal?.throwIfAborted();
              }
            }
            return await readUsageAccountingSnapshots({ reads: accountingReads, nowMs: accountingNowMs, projectScopeKeys,
              authenticationFailure: homeAuthenticationRefused(),
              // Delegated requests sign the exact Accounting route admitted by Home.
              offerBundledPriceCatalog: !authorization && !callerContext.externalActionCredential,
              post: async (path, body, accept) => {
                const authorization = resolveRequestHeaders({ context, effectActionId: USAGE_QUERY_ACTION_ID_V1, method: 'POST', path, body });
                if (!authorization.ok) return externalActionHeaderRefusalFailure(authorization);
                const dispatched = await dispatchAccountServerActionHttpRequest({ headers: authorization.headers, method: 'POST', path, body,
                  signal: context.signal, sideEffectClass: 'read', accept });
                if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
                if (!dispatched.ok) return { sourceFailure: dispatched };
                return { response: dispatched.response };
              },
            });
          })();
          const coachQueryKeys = new Set(request.queries
            .filter(query => query.includeAccounting && query.includeSessionEvidence && query.includeCoach !== false)
            .map(getUsageQueryKey));
          const connectedAccountInputs = settleRead((async () => {
            if (!profileRead || !settingsRead) return null;
            const settings = await settingsRead;
            if (!settings.ok) throw settings.error;
            const profile = await profileRead;
            if (!profile.ok) throw profile.error;
            return { ...settings.value, profile: profile.value };
          })());
          const poolsRead = settleRead(Promise.resolve(profileRead).then(async (result): Promise<UsagePoolSourceSnapshot[]> => {
            if (!result) return [];
            if (!result.ok) throw result.error;
            const { projectUsagePoolRoster } = await import('@happier-dev/protocol/usage/resolveUsagePageAggregation');
            const groups = result.value.connectedAccountGroupsV4.map(group => {
              const roster = projectUsagePoolRoster(group.members);
              return {
                group: group.ref, groupKey: createCanonicalJsonSigningInput(group.ref),
                ...roster,
                activeAccountId: group.activeConnectedAccountId,
                includeBorrowedQuota: roster.borrowedMemberAccountIds !== undefined,
              };
            });
            const canReadSelection = !context.externalActionCredential && !context.externalActionExecutionAuthorization;
            const { callExactMachineRpc, withSharedMachineRpcTransport } = await import('@/session/transport/rpc/machineRpc');
            const settingsLifetime = getActiveAccountSettingsSnapshotLifetimeToken();
            const assertPoolReadCurrent = () => {
              context.signal?.throwIfAborted();
              if (getActiveAccountSettingsSnapshotLifetimeToken() !== settingsLifetime) {
                throw createActionExecuteFailureError({ ok: false, errorCode: 'scope-retired', error: 'scope-retired' });
              }
            };
            const poolHost = {
              assertCurrent: assertPoolReadCurrent,
              readPoolSelection: (request: ConnectedServicePoolSelectionGetRequestV1) => {
                assertPoolReadCurrent();
                return callExactMachineRpc({ credentials, serverUrl: serverHttpBaseUrl, machineId: request.machineId,
                  method: CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, request, signal: context.signal, requireCurrentMachine: true });
              },
            };
            let poolAction: Promise<typeof import('@happier-dev/protocol/connect/execute-configuration-action')> | undefined;
            const readSelection = async (machineId: string, group: (typeof groups)[number]['group'],
              includeBorrowedQuota: boolean): Promise<UsageQueryPoolSnapshot['selection']> => {
              try {
                const { readConnectedServicePoolSelectionV1 } = await (poolAction ??= import('@happier-dev/protocol/connect/execute-configuration-action'));
                const value = await readConnectedServicePoolSelectionV1(poolHost, { machineId, group,
                  ...(includeBorrowedQuota ? { includeBorrowedQuota: true } : {}) });
                if ('ok' in value) return { status: 'unknown', machineId, errorCode: value.errorCode };
                return 'group' in value ? { status: 'available', machineId, value, asOfMs: value.observedAtMs }
                  : { status: value.code === 'unsupported' ? 'unsupported' : 'unknown', machineId, errorCode: value.code };
              } catch {
                return { status: 'unknown', machineId, errorCode: 'pool_selection_unavailable' };
              }
            };
            const selections = new Map<string, ReturnType<typeof readSelection>>();
            return await withSharedMachineRpcTransport(async () => Promise.all(poolQueries.map(async query => ({ query,
              value: await Promise.all(groups.map(async ({ groupKey, includeBorrowedQuota, ...row }): Promise<UsageQueryPoolSnapshot> => {
                const machineId = query.machines.length === 1 ? query.machines[0] : undefined;
                if (!machineId || !canReadSelection) {
                  return { ...row, selection: { status: 'unsupported', errorCode: 'machine_context_unavailable' } };
                }
                const key = JSON.stringify([machineId, groupKey]);
                let selection = selections.get(key);
                if (!selection) {
                  selection = readSelection(machineId, row.group, includeBorrowedQuota);
                  selections.set(key, selection);
                }
                return { ...row, selection: await selection };
              })),
            }))));
          }));
          let appPriceCatalog: Promise<import('@happier-dev/protocol/usage/usageModelPriceSchemas').UsageModelPriceCatalog> | undefined;
          const appAccountingRead = settleRead(Promise.resolve(settingsRead).then(settingsResult => Promise.all(appReads.map(async (plan): Promise<UsageAccountingSourceSnapshot> => {
            const { query, period, environmentIds } = plan;
            if (query.population === 'public_eligible_personal') return { query, period, status: 'unsupported' };
            if (!readChild || !settingsResult?.ok) {
              return { query, period, status: 'error', errorCode: 'usage_app_prices_unavailable' };
            }
            const overrides = settingsResult.value.parsedSettings.usageModelPriceOverridesV1;
            const execute: Parameters<typeof readUsageAppCallsAccounting>[0]['execute'] = async (id, value, operation) => {
              context.signal?.throwIfAborted();
              const result = await readChild(id, value, operation);
              if (!result.ok) throw createActionExecuteFailureError(result);
              return result.result;
            };
            try {
              const value = await readUsageAppCallsAccounting({
                execute, serverId: serverIdentityId ?? serverId, request: usageQueryToAnalyticsRequest({ ...query, period }, accountingNowMs),
                environmentIds,
                readOverrides: () => overrides,
                readCatalog: async modelIds => {
                  const { selectUsageModelPriceCatalog } = await import('@happier-dev/protocol/usage/usageModelPriceDelivery');
                  const catalog = await (appPriceCatalog ??= (async () => {
                    const value = await readPrices(false, context);
                    if ('ok' in value) throw createActionExecuteFailureError(value);
                    return value;
                  })());
                  return selectUsageModelPriceCatalog(catalog, modelIds);
                },
                signal: context.signal,
              });
              return { query, period, status: 'available', value };
            } catch (error) {
              const refusal = parseActionExecuteFailure(error);
              if (refusal) {
                const { errorCode, details, failureCause } = refusal;
                return { query, period, status: 'error', errorCode, details, failureCause };
              }
              context.signal?.throwIfAborted();
              return { query, period, status: 'error',
                errorCode: error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'usage_query_failed' };
            }
          }))));
          const signed = Boolean(context.externalActionCredential || context.externalActionExecutionAuthorization);
          const authorizeQuotaRead = (request: Readonly<{ method: 'POST'; path: string; body: unknown }>) =>
            requireExternalActionHeaders(resolveRequestHeaders({ context, effectActionId: CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1, ...request }));
          const dispatchQuotaRead = async (path: string, body: unknown) => {
            const headers = authorizeQuotaRead({ method: 'POST', path, body });
            const result = await dispatchAccountServerActionHttpRequest({ headers: {
              ...headers, 'X-Happier-Request-Purpose': 'connected-accounts:quota-qualification',
            }, method: 'POST', path, body, signal: context.signal, sideEffectClass: 'read' });
            if (!result.ok) throw createActionExecuteFailureError(result);
            const refusal = classifyUsageHomeHttpFailure(result.response.status, result.response.data).refusal;
            if (refusal) throw createActionExecuteFailureError(refusal);
            return result.response;
          };
          const sharedQuotaRead = settleRead(readUsageSharedQuotaByQuery(userQueries, async sessionId => {
            try {
              const [{ readQualifiedProviderAccountSessionTeamQuotaV1 }, { createTeamCredentialQuotaReader },
                { parseBrokerQuotaFreshnessHeader }] = await Promise.all([
                import('./client/qualifiedConnectedAccountApi'),
                import('@/providers/broker/teamCredentialQuotaClient'),
                import('@happier-dev/protocol/providers/brokerRouteGrantV1'),
              ]);
              const binding = context.externalActionExecutionAuthorization?.binding;
              const machineId = binding?.machineId ?? (!signed ? input.machineId : undefined);
              const frame = await readQualifiedProviderAccountSessionTeamQuotaV1({
                query: { sessionId, initiatorMachineId: machineId }, token: credentials.token,
                signal: context.signal, dispatch: dispatchQuotaRead,
              });
              if (!frame) return { kind: 'none' };
              const { selection, value } = frame;
              if (!value.ok && value.reasonCode === 'machine_required' && selection && !signed && input.readTeamCredentialQuotaOnMachine) {
                const quota = await input.readTeamCredentialQuotaOnMachine({ resourceId: selection.resourceId, sessionId, signal: context.signal });
                if (!quota.ok) return { kind: 'error', errorCode: quota.reasonCode };
                return { kind: 'available', value: { ...selection, windows: quota.windows,
                  ...(quota.freshness ? { freshness: quota.freshness } : {}) } };
              }
              if (!value.ok) return value.reasonCode === 'not_bound'
                ? { kind: 'none' }
                : { kind: 'error', errorCode: value.reasonCode };
              if (!selection) return { kind: 'error', errorCode: 'usage_quota_read_failed' };
              const openTunnel = input.openTeamCredentialQuotaTunnel;
              let initiatorAccountId = binding?.accountId;
              if (value.routes.length > 0) {
                if (!openTunnel) return { kind: 'error', errorCode: 'no_online_machine' };
                const requestedStorage = !signed ? await storageRead : undefined;
                if ((binding?.accountEncryptionMode ?? (requestedStorage?.ok ? requestedStorage.value.mode : undefined)) !== 'e2ee') {
                  return { kind: 'error', errorCode: 'confidential_path_unavailable' };
                }
                const requestedProfile = !signed ? await profileRead : undefined;
                if (requestedProfile?.ok) initiatorAccountId = requestedProfile.value.id;
              }
              const freshness = parseBrokerQuotaFreshnessHeader(frame.freshness);
              const read = createTeamCredentialQuotaReader({
                initiatorMachineId: machineId, initiatorAccountId,
                openBroker: async () => ({ ...value, ...(freshness ? { freshness } : {}) }),
                openTunnel: openTunnel ?? (async () => { throw new Error('recipient_quota_tunnel_unavailable'); }),
              });
              const quota = await read({ resourceId: selection.resourceId, sessionId, includeFreshness: true, signal: context.signal });
              if (!quota.ok) return { kind: 'error', errorCode: quota.reasonCode };
              return { kind: 'available', value: { ...selection, windows: quota.windows,
                ...(quota.freshness ? { freshness: quota.freshness } : {}) } };
            } catch (error) {
              context.signal?.throwIfAborted();
              const cause = error instanceof Error ? error.cause : undefined;
              const refusal = parseActionExecuteFailure(error) ?? parseActionExecuteFailure(cause);
              return { kind: 'error',
                errorCode: refusal?.errorCode ?? readRpcErrorCode(error) ?? readRpcErrorCode(cause) ?? 'usage_quota_read_failed' };
            }
          }));
          const snapshots = await snapshotsRead;
          if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
          const refusal = snapshots.find((snapshot): snapshot is ActionExecuteFailure => 'ok' in snapshot);
          if (refusal) return refusal;
          // Cold plugin discovery has no abort signal, so start quota after the Accounting refusal check.
          const quotaRead = settleRead(connectedAccountInputs.then(async result => {
            if (!result.ok) throw result.error;
            if (!result.value) return undefined;
            const { storage, settings, parsedSettings, profile } = result.value;
            const [{ readCliUsageQuota }, { createCliConnectedServiceQuotaAccountRead }, { createProviderAccountUsageHistoryWitnessReader }] = await Promise.all([
              import('@/usage/readCliUsageQuota'), import('@/session/actions/connectedServiceActionDeps'),
              import('@/daemon/connectedServices/accountUsage/readQuota'),
            ]);
            // Every quota child shares the Account inputs admitted for this invocation.
            // Signed children carry their own exact Home proofs for quota effects.
            const quotaAccountRead = createCliConnectedServiceQuotaAccountRead({
              credentials, serverHttpBaseUrl, signal: context.signal, source: settings, settings: parsedSettings, storage,
              ...(signed ? {} : { readHistoryWitness: createProviderAccountUsageHistoryWitnessReader() }),
            });
            const pendingBatch = signed ? undefined : (await import('./session/pendingQueueV2Transport')).createPendingResetStartsBatchReader;
            return await readCliUsageQuota({ queries: userQueries, nowMs: accountingNowMs, context,
              readQuota: createQuotaReader(true, quotaAccountRead), accounts: profile.connectedAccountsV4,
              ...(pendingBatch ? { createPendingResetStartsBatchReader: sources => pendingBatch(sources, authorizeQuotaRead) } : {}),
              includeDaySummariesInHeads: !signed,
              readQuotaHeads: async (refs, range) => {
                const { readQualifiedProviderAccountUsageHeadsV4 } = await import('./client/qualifiedConnectedAccountApi');
                return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readQualifiedProviderAccountUsageHeadsV4({
                  refs, token: credentials.token, signal: context.signal,
                  // Signed quota admission allows batch current records and scalar history/coverage proofs.
                  ...(range ? { range } : {}),
                  dispatch: dispatchQuotaRead,
                }));
              },
            });
          }));
          // Reading legacy Coach suppressions can reseal Account KV, so start it only after Accounting admits the query.
          const suppressionsRead = coachQueryKeys.size > 0 && settingsRead
            ? settingsRead.then(result => result.ok
              ? settleRead(coachSuppressions(context, USAGE_QUERY_ACTION_ID_V1, result.value.storage, queryCredentials).read()) : undefined)
            : undefined;
          const storageResult = await storageRead;
          const accountStorage = storageResult?.ok ? storageResult.value : null;
          const storageError = storageResult?.ok === false ? storageResult.error : undefined;
          const accountStorageErrorCode = storageError instanceof Error && 'code' in storageError && typeof storageError.code === 'string'
            ? storageError.code : undefined;
          const { readCliUsageDetail } = await import('@/usage/readCliUsageDetail');
          context.signal?.throwIfAborted();
          const accounting = snapshots.filter((snapshot): snapshot is UsageAccountingSourceSnapshot => !('ok' in snapshot));
          const detailRead = readCliUsageDetail({ queries: userQueries.filter(query => query.includeAccounting && (query.includeSessionEvidence || query.includeWorkEvidence)),
            accounting, credentials: queryCredentials, serverId, serverHttpBaseUrl, accountEncryptionMode: accountStorage?.mode ?? null,
            accountStorageErrorCode,
            recipientEnvelopeReadiness: accountStorage?.recipientEnvelopeReadiness,
            allowPrivateRead: Boolean(coachCustody) || !signed,
            ...(coachCustody ? { allowWorkRead: false } : {}),
            nowMs: accountingNowMs, signal: context.signal,
            resolveHeaders: request => {
              const authorization = resolveRequestHeaders({ context, effectActionId: USAGE_QUERY_ACTION_ID_V1, ...request });
              return requireExternalActionHeaders(authorization);
            },
          });
          const mcpCatalogRead = Promise.all([detailRead, suppressionsRead]).then(async ([detail, suppressions]) => {
            if (!accountStorage || suppressions?.ok === false
              || !detail.howYouWork.some(row => row.detail.coach?.detail?.mcpUsage?.length)) return;
            context.signal?.throwIfAborted();
            const [{ loadMcpServerCatalogV1 }, { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowReadResponseV1Schema }] = await Promise.all([
              import('@happier-dev/protocol/mcp/servers/serverCatalogV1'), import('@happier-dev/protocol/mcp/servers/serverRowsV1'),
            ]);
            const catalog = await loadMcpServerCatalogV1({ ...accountStorage, signal: context.signal,
              readRow: async () => McpServerCatalogRowReadResponseV1Schema.parse(await read(MCP_SERVER_CATALOG_ROWS_ROUTE_V1)) });
            context.signal?.throwIfAborted();
            return catalog;
          });
          const [detail, appAccounting, quotaResult, sharedQuotaResult, poolResult, connectedAccounts, settingsResult, suppressions, mcpCatalog] = await Promise.all([
            detailRead, appAccountingRead, quotaRead, sharedQuotaRead,
            Promise.race([poolsRead, connectedAccountInputs.then(result => result.ok ? poolsRead : result)]),
            connectedAccountInputs, settingsRead, suppressionsRead, mcpCatalogRead,
          ]);
          if (!appAccounting.ok) throw appAccounting.error;
          accounting.push(...appAccounting.value);
          const quotaError = quotaResult.ok ? undefined : quotaResult.error;
          const quotaErrorCode = quotaError instanceof Error && 'code' in quotaError && typeof quotaError.code === 'string'
            ? quotaError.code : 'usage_quota_read_failed';
          const quota: NonNullable<Parameters<typeof resolveUsagePageAggregation>[0]['quota']> = quotaResult.ok
            ? { status: 'unknown' } : { status: quotaErrorCode === 'unsupported' ? 'unsupported' : 'unknown', errorCode: quotaErrorCode };
          if (!sharedQuotaResult.ok) throw sharedQuotaResult.error;
          const ownedQuotaByQuery = quotaResult.ok ? quotaResult.value : undefined;
          const quotaByQuery = sharedQuotaResult.value.size > 0
            ? new Map(userQueries.flatMap(query => {
              const key = getUsageQueryKey(query);
              const owned = ownedQuotaByQuery ? ownedQuotaByQuery.get(key) : quota;
              const combined = mergeUsageSharedQuota(owned, sharedQuotaResult.value.get(key));
              return combined ? [[key, combined] as const] : [];
            }))
            : ownedQuotaByQuery;
          const pools = poolResult.ok ? poolResult.value : undefined;
          const accountSettings = settingsResult?.ok ? settingsResult.value.parsedSettings : undefined;
          const preferences = accountSettings?.usageCoachPreferencesV1;
          const pricingOverrides = accountSettings?.usageModelPriceOverridesV1;
          const accountId = signedCoachRead?.binding.accountId ?? (connectedAccounts.ok ? connectedAccounts.value?.profile.id : undefined)
            ?? readAccountIdFromToken(credentials.token) ?? context.runtimeAccountId;
          context.signal?.throwIfAborted();
          let suppressionState: UsageCoachSuppressionStateV1 | undefined;
          let coachFailure: UsageQuerySourceState | undefined;
          if (suppressions) {
            if (suppressions.ok) {
              suppressionState = suppressions.value;
            } else {
              const error = suppressions.error;
              const refusal = parseActionExecuteFailure(error)
                ?? parseActionExecuteFailure(error instanceof Error ? error.cause : undefined);
              const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
                ? error.code : 'coach_preferences_unavailable';
              coachFailure = { source: USAGE_COACH_PREFERENCES_READ_SOURCE, status: 'error',
                errorCode: refusal?.errorCode ?? code, details: refusal?.details, failureCause: refusal?.failureCause };
              for (const key of coachQueryKeys) {
                const phases = detail.howYouWorkProgress.get(key);
                detail.howYouWorkProgress.set(key, {
                  pending: phases?.pending ?? false, sources: [...(phases?.sources ?? []), coachFailure],
                });
              }
            }
            context.signal?.throwIfAborted();
          }
          const aggregation = { queries: request.queries, accountSettings, quota, quotaByQuery, pools, pricingOverrides, coachPreferences: preferences ?? null, nowMs: accountingNowMs,
            accounting, work: detail.work, howYouWork: detail.howYouWork, howYouWorkProgress: detail.howYouWorkProgress,
            sources: [{ source: 'coach_preferences', status: preferences ? 'available' as const : 'unknown' as const },
              { source: 'pricing_overrides', status: pricingOverrides === undefined ? 'unknown' as const : 'available' as const }],
          };
          const accountingQueries = request.queries.filter(query => query.includeAccounting);
          if (accountingQueries.length === 0) return resolveUsageQuotaPageAggregation(aggregation);
          const catalogsByQuery = new Map(accounting.map(snapshot => [getUsageQueryKey(snapshot.query), snapshot.value?.priceCatalog]));
          const catalogs = accountingQueries.map(query => catalogsByQuery.get(getUsageQueryKey(query)));
          const admittedCatalog = catalogs.every(catalog => catalog !== undefined) ? catalogs[0] : undefined;
          const fallbackCatalog = admittedCatalog ?? (await import('@happier-dev/protocol/usage/usageModelPriceCatalog')).bundledUsageModelPriceCatalog;
          const result = resolveUsagePageAggregation(aggregation, fallbackCatalog);
          if (!result.results.some(slice => slice.coach)) return result;
          const [{ admitUsageCoachRemedies, applyUsageCoachPreferences }, { buildUsageCoachRemedies }, { withoutUsageCoach }] = await Promise.all([
            import('@happier-dev/protocol/usage/coach/evaluateUsageCoach'), import('@happier-dev/protocol/usage/coach/buildUsageCoachRemedies'),
            import('@happier-dev/protocol/usage/projectUsageQueryDelivery'),
          ]);
          const nowMs = accountingNowMs;
          return { ...result, results: result.results.map(slice => {
            const coach = slice.coach;
            if (!coach) return slice;
            // Unread dismissals and snoozes cannot make findings actionable again.
            if (coachFailure && coachQueryKeys.has(slice.key)) return withoutUsageCoach(slice);
            const evidence = detail.howYouWork.find(row => getUsageQueryKey(row.query) === slice.key)?.detail.coach;
            const admitted = admitUsageCoachRemedies(coach, buildUsageCoachRemedies({ findings: coach.findings,
              composition: evidence?.composition ?? [], mcpUsage: evidence?.detail?.mcpUsage,
              mcpCatalog, sessions: detail.sessions, serverId, accountId }));
            return { ...slice, coach: suppressionState ? applyUsageCoachPreferences(admitted, suppressionState, nowMs) : admitted };
          }) };
        } finally {
          lifetime.abort();
        }
      },
    },
    projectWorkerAction: async ({ actionId, input: actionInput, context, signal }) => {
      const parsed = ProjectWorkerActionInputSchemasV1[actionId].parse(actionInput);
      const targetServerId = 'workspace' in parsed ? parsed.workspace.serverId : parsed.serverId;
      if (!await accountOperandMatchesHome(targetServerId, context)) return homeMismatch();
      const mismatch = await accountServerTargetMismatch(context);
      if (mismatch) return mismatch;
      if (actionId === 'machines.worker.policy.get' || actionId === 'machines.worker.policy.set') {
        // The incumbent metadata socket has no external Action signing carrier.
        if (context.externalActionCredential) return externalTransportUnsupported(context);
        const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
        const client = await createAccountServerMachineFinitePolicyClient({
          machineId: ProjectWorkerActionInputSchemasV1[actionId].parse(actionInput).machineId,
          credentials: input.credentials?.token === input.token ? input.credentials : {token: input.token, encryption: null},
          serverHttpBaseUrl, signal,
          isCredentialCurrent: async () => lifetime === getActiveAccountSettingsSnapshotLifetimeToken()
            && (!input.isCredentialCurrent || await input.isCredentialCurrent()),
        });
        if (actionId === 'machines.worker.policy.get') return await client.get();
        const mutation = ProjectWorkerActionInputSchemasV1[actionId].parse(actionInput);
        return await client.set({expectedPolicy: mutation.expectedPolicy, expectedMetadataVersion: mutation.expectedMetadataVersion, policy: mutation.policy});
      }
      if (actionId !== 'projects.worker.preferences.get' && actionId !== 'projects.worker.preferences.set'
        && actionId !== 'projects.worker.preferences.reset' && actionId !== 'projects.service.placement.get'
        && actionId !== 'projects.service.placement.set') {
        return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
      }
      const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
      const isCurrent = async () => !signal?.aborted && lifetime === getActiveAccountSettingsSnapshotLifetimeToken()
        && (!input.isCredentialCurrent || await input.isCredentialCurrent());
      const client = await createAccountServerWorkspaceWorkerPreferenceClient({
        token: input.token, credentials: input.credentials, serverHttpBaseUrl, context, actionId, signal,
        isCredentialCurrent: input.isCredentialCurrent, onRequestIssued: input.onRequestIssued,
        resolveRequestHeaders: (request) => {
          const authorization = resolveRequestHeaders(request);
          return requireExternalActionHeaders(authorization);
        },
      });
      if (!client) return { status: 'unavailable' };
      if (actionId === 'projects.service.placement.get') {
        const request = ProjectWorkerActionInputSchemasV1[actionId].parse(actionInput);
        const desired = await client.getService(request);
        if (desired.status !== 'ready') return desired;
        const unavailable = (reasonCode: 'external_observation_unsupported' | 'observation_unavailable') => ({
          ...desired, actual: { status: 'unavailable' as const, reasonCode },
        });
        // Project-row discovery has no verified external-effect carrier. Never substitute
        // the daemon's Account credential for an externally authorized read principal.
        if (context.externalActionCredential || context.externalActionExecutionAuthorization) return unavailable('external_observation_unsupported');
        const credentials = input.credentials?.token === input.token ? input.credentials : { token: input.token, encryption: null };
        try {
          if (!await isCurrent()) return { status: 'unavailable' };
          const observation = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readProjectAccountRowsObservation({
            credentials, serverId: targetServerId, signal, selection: { kinds: ['workspace-ref', 'relationship-graph'] },
          }));
          const rows = observation.snapshot;
          const actual = await observeProjectServicePlacementActualV1({ ...request,
            workspaceRefs: rows.workspaceRefs, relationships: rows.relationships,
            readChildMachines: async machineIds => {
              const localProfileId = configuration.activeServerId;
              const { readWorkspaceSyncChildMachineFacts } = await import('@/workspaces/sync/workspaceSyncTargetAuthority');
              return await readWorkspaceSyncChildMachineFacts({ serverId: targetServerId, serverHttpBaseUrl, localProfileId, credentials, signal,
                purpose: 'admitted_mapping', machineIds });
            },
            isCurrent: async () => await isCurrent() && await observation.isCurrent(),
            readSnapshot: async snapshot => (await import('@/session/transport/rpc/machineRpc')).callExactMachineRpc({ credentials, serverUrl: serverHttpBaseUrl,
              machineId: snapshot.machineId, method: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
              request: snapshot, requireCurrentMachine: true, signal }),
          });
          return await isCurrent() ? { ...desired, actual } : { status: 'unavailable' };
        } catch { return await isCurrent() ? unavailable('observation_unavailable') : { status: 'unavailable' }; }
      }
      if (actionId === 'projects.service.placement.set') return await client.setService(ProjectWorkerActionInputSchemasV1[actionId].parse(actionInput));
      if (actionId === 'projects.worker.preferences.get') return await client.get(ProjectWorkerActionInputSchemasV1[actionId].parse(actionInput));
      if (actionId === 'projects.worker.preferences.set') return await client.set(ProjectWorkerActionInputSchemasV1[actionId].parse(actionInput));
      if (actionId === 'projects.worker.preferences.reset') return await client.reset(ProjectWorkerActionInputSchemasV1[actionId].parse(actionInput));
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    },
    machineAccessAction: async ({ actionId, input: actionInput, context: actionContext, signal }) => {
      const target = MachineAccessPrepareKeysInputV1Schema.parse({
        serverId: actionInput && typeof actionInput === 'object' ? Reflect.get(actionInput, 'serverId') : undefined,
        machineId: actionInput && typeof actionInput === 'object' ? Reflect.get(actionInput, 'machineId') : undefined,
      });
      if (!await accountOperandMatchesHome(target.serverId, actionContext)) return homeMismatch();
      const mismatch = await accountServerTargetMismatch(actionContext);
      if (mismatch) return mismatch;
      if (signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
      if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
        return { ok: false, errorCode: 'machine_access_stale_scope', error: 'machine_access_stale_scope' };
      }
      const prepareKeys = async () => {
        const { prepareMachineAccessKeyEnvelopes } = await import('@/api/machineAccessGrantEnvelopeHost');
        return await prepareMachineAccessKeyEnvelopes({
          credentials: input.credentials, serverHttpBaseUrl, ...target,
          ...(signal ? { signal } : {}), ...(input.isCredentialCurrent ? { isCredentialCurrent: input.isCredentialCurrent } : {}),
          ...(serverIdentityId ? { serverIdentityId } : {}),
          requestHeaders: (request) => {
            const headers = resolveRequestHeaders({ context: actionContext, effectActionId: actionId, ...request });
            if (!headers.ok) throw createAuthenticationHttpStatusError(401, 'Machine key preparation authority unavailable');
            return headers.headers;
          },
        });
      };
      if (actionId === 'machines.access.prepareKeys') return await prepareKeys();
      const spec = getActionSpec(actionId);
      const request = bindMachineAccessActionHttpRequestV1(actionId, actionInput);
      const requestHeaders = resolveRequestHeaders({ context: actionContext, effectActionId: actionId,
        method: request.method, path: request.path, ...(request.body === undefined ? {} : { body: request.body }) });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      const dispatch = await dispatchAccountServerActionHttpRequest({ headers: requestHeaders.headers,
        method: request.method, path: request.path, ...(request.body === undefined ? {} : { body: request.body }),
        sideEffectClass: spec.sideEffectClass, ...(signal ? { signal } : {}) });
      if (!dispatch.ok) return dispatch;
      const { response } = dispatch;
      if (response.status === 403) {
        const refusal = readHomeDomainActionErrorV1(response.data);
        // This Action is one Home request, and the Home refused the caller before running it.
        if (refusal?.code === 'present_user_required') return { ok: false, errorCode: refusal.code, error: refusal.code, effectAttempted: false };
      }
      if (isAuthenticationStatus(response.status)) throw createAuthenticationHttpStatusError(response.status, 'Machine access Action authentication failed', response.data);
      if (response.status < 200 || response.status >= 300) {
        const refusalReader = actionId === 'machines.presence.read' ? MachineAccessRefusalV1Schema : MachineAccessRefusalV1Reader;
        const refused = refusalReader.safeParse(response.data);
        if (refused.success) return refused.data;
        if ([404, 405, 501].includes(response.status)) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        throw createHttpStatusError(response.status, 'Machine access Action request failed');
      }
      if (actionId !== 'machines.access.grant.set' && actionId !== 'machines.access.grant.remove') {
        return machineAccessHttpAnswerReaderV1(actionId)!.parse(response.data);
      }
      const output = MachineAccessMutationResultV1Reader.parse(response.data);
      const readGrants = async () => {
        const readActionId = 'machines.access.grants.list';
        const read = bindMachineAccessActionHttpRequestV1(readActionId, target);
        const headers = resolveRequestHeaders({ context: actionContext, effectActionId: readActionId, method: read.method, path: read.path });
        if (!headers.ok) return null;
        const refreshed = await dispatchAccountServerActionHttpRequest({ headers: headers.headers, method: read.method, path: read.path,
          sideEffectClass: 'read', ...(signal ? { signal } : {}) });
        return refreshed.ok && refreshed.response.status === 200 ? refreshed.response.data : null;
      };
      // Home has already applied the permission change, including removal when the private record is unreadable.
      const editOwnerShare = async () => {
        const credentials = input.credentials;
        if (!credentials) return;
        const { readMachineOwnerShareChangeV1, readMachineOwnerShareRemainingV1, updateMachineOwnerShareStatementV1 } =
          await import('@happier-dev/protocol/machines/machineOwnerShareStatementV1');
        const change = readMachineOwnerShareChangeV1(actionId, actionInput, output);
        if (!change) return;
        // The row names the owner and the mode without a key.
        const { readPublishedMachineRow } = await import('@/api/machine/readPublishedMachineRow');
        const machine = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readPublishedMachineRow(target.machineId, credentials, { signal }));
        if (machine?.access?.resourceMode !== 'e2ee') return;
        if (machine.access.custodian.accountId !== readAccountIdFromToken(credentials.token)) {
          if (machine.access.role !== 'manage') return;
          if (!credentials.encryption || !serverIdentityId) return 'locked';
          const [{ callExactMachineRpc }, { MachineOwnerShareChangeResultV1Schema }] = await Promise.all([
            import('@/session/transport/rpc/machineRpc'), import('@happier-dev/protocol/machines/machineOwnerShareStatementSchemaV1')]);
          // Only the owner's Happier can seal the record. Home saved this change, and the computer checks both.
          return MachineOwnerShareChangeResultV1Schema.parse(await callExactMachineRpc({ credentials, machineId: machine.id,
            serverUrl: serverHttpBaseUrl, method: RPC_METHODS.MACHINES_OWNER_SHARE_CHANGE, request: { machineId: machine.id, ...change }, signal })).status;
        }
        const { readCliMachineOwnerShareMaterial } = await import('@/api/machine/machineOwnerShareMaterial');
        const material = readCliMachineOwnerShareMaterial(credentials, serverHttpBaseUrl, signal);
        // The computer keeps deciding by the older record, so this isn't finished.
        if (!material || !serverIdentityId) return 'locked';
        const { installationId } = machine;
        if (!installationId) return 'unavailable';
        const { createAccountServerMachineMetadataClient } = await import('@/api/machine/accountServerMachineMetadata');
        const { getRandomBytes } = await import('@/api/encryption');
        const withMetadata = await createAccountServerMachineMetadataClient({
          ...target, credentials, serverHttpBaseUrl, signal, isCredentialCurrent: input.isCredentialCurrent,
        });
        return await withMetadata(port => updateMachineOwnerShareStatementV1({ ...material, port,
          identity: { homeId: serverIdentityId, accountId: material.accountId, machineId: machine.id, installationId },
          change, randomBytes: getRandomBytes, signal,
          readRemaining: async () => readMachineOwnerShareRemainingV1(await readGrants(), machine.id, material.accountId) }));
      };
      const shareWrite = await editOwnerShare().catch(() => 'unavailable');
      if (shareWrite !== undefined && shareWrite !== 'applied' && shareWrite !== 'unchanged' && shareWrite !== 'satisfied') {
        return { ok: false, errorCode: MACHINE_OWNER_SHARE_WRITE_INCOMPLETE, error: 'Sharing is incomplete. Retry the same operation.', effectAttempted: true };
      }
      if (actionId !== 'machines.access.grant.set' || output.kind !== 'saved' || !output.canPrepareKeys) return output;
      const prepared = await prepareKeys().catch(() => null);
      if (prepared?.kind !== 'prepared') return output;
      const audience = MachineAccessGrantsListResultV1Reader.safeParse(await readGrants());
      if (!audience.success || 'kind' in audience.data) return output;
      const row = audience.data.grants.find(grant => JSON.stringify(grant.principal) === JSON.stringify(output.grant.principal));
      return row ? { ...output, readiness: row.readiness, canPrepareKeys: row.audience.some(member => member.canPrepareKeys) } : output;
    },
    managedInventoryDelete: async ({ input: body, context, signal }) => {
      const actionId = MANAGED_DELETE_ACTION_ID_V1;
      const unavailable = await qualifiedHomeActionFailure({ actionId, homeId: body.homeId, context, signal });
      if (unavailable) return unavailable;
      const path = managedMachineActionEndpointPathV1(actionId);
      const access = resolveRequestHeaders({ context, effectActionId: actionId, method: 'POST', path, body });
      if (!access.ok) return externalActionHeaderRefusalFailure(access);
      const { sideEffectClass } = getActionSpec(actionId);
      const dispatch = await dispatchAccountServerActionHttpRequest({ headers: access.headers, method: 'POST', path, body, signal, sideEffectClass });
      if (!dispatch.ok) return dispatch;
      if (input.isCredentialCurrent && !await input.isCredentialCurrent())
        return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
      const { response } = dispatch;
      if (response.status < 200 || response.status >= 300) {
        const refusal = ManagedErrorV1Schema.safeParse(response.data);
        if (refusal.success) return { ok: false, errorCode: refusal.data.code, error: refusal.data.code };
        if (response.status === 401 || response.status === 403) return projectUnsignedHomeAuthorizationHttpFailure(response.status);
        if (response.status === 404 || response.status === 405) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
        throw createHttpStatusError(response.status, 'Managed Machine Action request failed');
      }
      return settleAccountServerActionHttpOutput({ data: response.data, outputSchema: ManagedInventoryDeleteOutputV1Schema, sideEffectClass });
    },
    managedMachineAction: async ({ actionId, input: actionInput, context: actionContext, signal }) => {
      // The Action catalog owns Account placement, including cancellation and
      // setup decisions. Native effects retain the exact-controller adapter.
      const spec = getActionSpec(actionId);
      if (resolveActionExecutionPlacementForInput(spec, actionInput, actionContext.actionCaller, actionContext.surface ?? 'cli') !== 'account') {
        return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
      }
      const parsed = ManagedMachineActionInputSchemasV1[actionId].safeParse(actionInput);
      if (!parsed.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      const body = parsed.data;
      const homeId = 'selection' in body ? resolveManagedAcquireReviewV1(body).homeId : 'homeId' in body ? body.homeId : undefined;
      if (!homeId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      const unavailable = await qualifiedHomeActionFailure({ actionId, homeId, context: actionContext, signal });
      if (unavailable) return unavailable;
      if (actionId === 'machines.provisioners.list') {
        if (actionContext.externalActionCredential || actionContext.externalActionExecutionAuthorization) return externalTransportUnsupported(actionContext);
        const { executeCliManagedProvisionerList } = await import('@/machines/managed/provisionerDiscovery');
        const result = await executeCliManagedProvisionerList({
          value: ManagedMachineActionInputSchemasV1['machines.provisioners.list'].parse(body),
          credentials: input.credentials?.token === input.token ? input.credentials : { token: input.token, encryption: null },
          serverUrl: serverHttpBaseUrl, signal, homeDomainAction: deps.homeDomainAction!,
        });
        if (input.isCredentialCurrent && !await input.isCredentialCurrent())
          return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
        return result;
      }
      const post: Parameters<typeof executeCliManagedAccountPower>[0]['post'] = async (suffix, request, schema, requestSignal = signal) => {
        const path = `/v1/machines/managed/controller/${suffix}`;
        const headers = requireExternalActionHeaders(resolveRequestHeaders({
          context: actionContext, effectActionId: actionId, method: 'POST', path, body: request,
        }));
        const dispatch = await dispatchAccountServerActionHttpRequest({ headers, method: 'POST', path, body: request,
          sideEffectClass: spec.sideEffectClass, ...(requestSignal ? { signal: requestSignal } : {}) });
        if (!dispatch.ok) throw new ManagedMachineControllerError(dispatch.errorCode ?? 'managed_request_failed');
        if (dispatch.response.status < 200 || dispatch.response.status >= 300) {
          const refusal = ManagedErrorV1Schema.safeParse(dispatch.response.data);
          throw Object.assign(new ManagedMachineControllerError(refusal.success ? refusal.data.code : 'managed_request_failed'),
            { status: dispatch.response.status });
        }
        return schema.parse(dispatch.response.data);
      };
      const requestManagedMachineAction = async (effectActionId: ManagedMachineActionIdV1, requestBody: unknown) => {
        const path = managedMachineActionEndpointPathV1(effectActionId);
        const sideEffectClass = getActionSpec(effectActionId).sideEffectClass;
        const requestHeaders = resolveRequestHeaders({ context: actionContext, effectActionId, method: 'POST', path, body: requestBody });
        if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
        const dispatch = await dispatchAccountServerActionHttpRequest({
          headers: requestHeaders.headers, method: 'POST', path, body: requestBody, sideEffectClass,
          ...(signal ? { signal } : {}),
        });
        if (!dispatch.ok) return dispatch;
        if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
          return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' } as const;
        }
        const { response } = dispatch;
        if (response.status < 200 || response.status >= 300) {
          const refusal = ManagedErrorV1Schema.safeParse(response.data);
          if (refusal.success) return { ok: false, errorCode: refusal.data.code, error: refusal.data.code } as const;
          const confirmedRollback = readHomeDomainConfirmedRollbackV1(response.status, response.data);
          if (confirmedRollback) {
            return { ok: false, errorCode: confirmedRollback.code, error: confirmedRollback.code } as const;
          }
          if (isAuthenticationStatus(response.status)) {
            throw createAuthenticationHttpStatusError(response.status, 'Managed Machine Action authentication failed', response.data);
          }
          if ([404, 405, 501].includes(response.status)) {
            return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${effectActionId}` } as const;
          }
          throw createHttpStatusError(response.status, 'Managed Machine Action request failed');
        }
        return settleAccountServerActionHttpOutput({
          data: response.data, outputSchema: ManagedMachineActionOutputSchemasV1[effectActionId], sideEffectClass,
        });
      };
      if (actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1) {
        const authorization = actionContext.externalActionExecutionAuthorization;
        const requester = readRequesterAccountActionTransportContext(authorization);
        if (authorization && (!requester || readAccountIdFromToken(requester.credentials.token) !== authorization.binding.accountId)) {
          return externalActionHeaderRefusalFailure(refuseExternalActionHeaders('requester_account_custody_mismatch', authorization.binding.requestId));
        }
        try {
          const { executeCliManagedAccountRetry } = await import('@/machines/managed/accountRetry');
          return await executeCliManagedAccountRetry({
            body: ManagedMachineActionInputSchemasV1[MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1].parse(body),
            credentials: requester?.credentials ?? credentials, context: actionContext,
            serverUrl: requester?.serverHttpBaseUrl ?? serverHttpBaseUrl, signal, post,
            ...(input.machineId && input.externalActionMachineInstallationId && input.externalActionMachineRequestPrivateKey
              ? { enrollmentPolicyHost: { controller: { machineId: input.machineId, installationId: input.externalActionMachineInstallationId },
                externalActionMachineRequestPrivateKey: input.externalActionMachineRequestPrivateKey } } : {}),
            ...(!requester || (requester.credentials.token === credentials.token
              && normalizeServerHttpBaseUrl(requester.serverHttpBaseUrl) === normalizeServerHttpBaseUrl(serverHttpBaseUrl))
              ? { resolveServerFeaturesSnapshot: input.resolveServerFeaturesSnapshot } : {}),
          });
        } catch (error) {
          if (error instanceof ManagedMachineControllerError) return error.toActionFailure(actionId);
          throw error;
        }
      }
      if (actionId === 'machines.managed.inspect') {
        const inspection = ManagedMachineActionInputSchemasV1['machines.managed.inspect'].parse(body);
        const retained = await requestManagedMachineAction(MANAGED_GET_ACTION_ID_V1, { homeId, managedId: inspection.managedId });
        const refusal = ActionExecuteFailureAnswerSchema.safeParse(retained);
        if (refusal.success) return refusal.data;
        const read = ManagedMachineActionOutputSchemasV1['machines.managed.get'].parse(retained);
        const machine = unwrapManagedMachineReadV1(read);
        const credentials = input.credentials?.token === input.token ? input.credentials : { token: input.token, encryption: null };
        if (inspection.includeGuestDiagnostics) {
          const opened = isManagedOpaquePresetMachineV1(machine)
            ? await openManagedMachineRead({ read, credentials, serverHttpBaseUrl, signal })
            : machine;
          const { readCliManagedAccountGuestDiagnostics } = await import('@/machines/managed/accountDiagnostics');
          const guestDiagnostics = await readCliManagedAccountGuestDiagnostics({ machine: opened, context: actionContext,
            credentials, serverUrl: serverHttpBaseUrl, signal });
          return { machine, guestDiagnostics };
        }
        if (!machine.controller) {
          try {
            const { executeCliManagedAccountInspect } = await import('@/machines/managed/accountInspect');
            return await executeCliManagedAccountInspect({ machine, context: actionContext,
              credentials, serverUrl: serverHttpBaseUrl, signal, post });
          } catch (error) {
            if (error instanceof ManagedMachineControllerError) return error.toActionFailure(actionId);
            throw error;
          }
        }
        return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
      }
      if (isManagedMetadataControlActionIdV1(actionId)) {
        try {
          const admitted = await post('admit-control', { action: actionId, input: body, requestId: actionContext.actionRequestId },
            ManagedMetadataControlAdmissionOutputV1Schema);
          return projectManagedMetadataControlResultV1(admitted);
        } catch (error) {
          if (error instanceof ManagedMachineControllerError) return error.toActionFailure(actionId);
          throw error;
        }
      }
      if (isManagedControlAdmissionActionIdV1(actionId)) {
        try {
          const execution: Omit<Parameters<typeof executeCliManagedAccountPower>[0], 'body'> = {
            context: actionContext, credentials: input.credentials?.token === input.token ? input.credentials : { token: input.token, encryption: null },
            serverUrl: serverHttpBaseUrl, signal,
            post };
          return actionId === MANAGED_RESIZE_ACTION_ID_V1
            ? await (await import('@/machines/managed/accountResize')).executeCliManagedAccountResize({ ...execution, body: ManagedMachineActionInputSchemasV1[MANAGED_RESIZE_ACTION_ID_V1].parse(body) })
            : actionId === MANAGED_DELETE_ACTION_ID_V1
            ? await (await import('@/machines/managed/accountDelete')).executeCliManagedAccountDelete({ ...execution, body: ManagedMachineActionInputSchemasV1[MANAGED_DELETE_ACTION_ID_V1].parse(body) })
            : await (await import('@/machines/managed/accountPower')).executeCliManagedAccountPower({
                ...execution, body: ManagedMachineActionInputSchemasV1['machines.managed.power.set'].parse(body),
                readMachine: async managedId => {
                    const read = await requestManagedMachineAction(MANAGED_GET_ACTION_ID_V1, { homeId, managedId });
                    const refusal = parseActionExecuteFailure(read);
                    if (refusal) throw ManagedMachineControllerError.fromActionFailure(refusal, actionId);
                    const parsed = ManagedMachineActionOutputSchemasV1[MANAGED_GET_ACTION_ID_V1].safeParse(read);
                    if (!parsed.success) return null;
                    const machine = unwrapManagedMachineReadV1(parsed.data);
                    return machine.homeId === homeId && machine.id === managedId ? machine : null;
                },
            });
        } catch (error) {
          if (error instanceof ManagedMachineControllerError) return error.toActionFailure(actionId);
          throw error;
        }
      }
      return await requestManagedMachineAction(actionId, body);
    },
    machinePresetArchive: async request => (await import('@/machines/managed/accountPresetArchive')).executeCliMachinePresetArchive(request, {
      credentials: input.credentials?.token === input.token ? input.credentials : { token: input.token, encryption: null },
      serverUrl: serverHttpBaseUrl, executingMachineId: input.machineId, transport: deps.machinePresetAction!,
      readPreparationCleanupHost: async ({ machineId, context, signal }) => {
        const authorization = context.externalActionExecutionAuthorization;
        // The canonical header owner refuses an external credential without its
        // signed root before the direct requester token can be considered.
        if (!authorization) requireExternalActionHeaders(resolveRequestHeaders({ context,
          effectActionId: MACHINE_PRESET_ARCHIVE_ACTION_ID_V1, method: 'GET', path: `/v1/machines/${encodeURIComponent(machineId)}` }));
        return await readCurrentAccountMachinePreparationCleanupHost({ machineId, serverHttpBaseUrl, signal,
          ...(authorization ? { authorization } : { token: input.token }) });
      },
    }),
    machinePresetOpen: async ({ presets, expectedTeamId, context: actionContext, signal }) => await openCliMachinePresetsForRequester({
      presets, expectedTeamId, context: actionContext, token: input.token, credentials: input.credentials, serverUrl: serverHttpBaseUrl,
      ...(signal ? { signal } : {}) }),
    machinePresetAction: async ({ actionId, input: actionInput, context: actionContext, signal }) => {
      const unavailable = await qualifiedHomeActionFailure({ actionId, homeId: actionInput.homeId, context: actionContext, signal });
      if (unavailable) return unavailable;
      const send = async (value: MachinePresetWireInputV1) => {
        const body = MachinePresetWireInputSchemasV1[actionId].parse(value);
        const path = machinePresetActionEndpointPathV1(actionId);
        const root = actionContext.externalActionExecutionAuthorization?.binding.actionId;
        const requestHeaders = resolveRequestHeaders({ context: actionContext,
          effectActionId: root === MACHINE_PRESET_ARCHIVE_ACTION_ID_V1 ? root : actionId, method: 'POST', path, body });
        if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
        const sideEffectClass = getActionSpec(actionId).sideEffectClass;
        const dispatch = await dispatchAccountServerActionHttpRequest({
          headers: requestHeaders.headers, method: 'POST', path, body, sideEffectClass,
          ...(signal ? { signal } : {}),
        });
        if (!dispatch.ok) return dispatch;
        const { response } = dispatch;
        if (sideEffectClass === 'read' && input.isCredentialCurrent && !await input.isCredentialCurrent()) {
          return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
        }
        const outputSchema = MachinePresetWireOutputSchemasV1[actionId];
        if (response.status < 200 || response.status >= 300) {
          const output = outputSchema.safeParse(response.data);
          if (output.success && (output.data.kind === 'conflict' || output.data.kind === 'refused')) return output.data;
          if (isAuthenticationStatus(response.status)) {
            throw createAuthenticationHttpStatusError(response.status, 'Machine preset Action authentication failed', response.data);
          }
          if ([404, 405, 501].includes(response.status)) {
            return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          }
          throw createHttpStatusError(response.status, 'Machine preset Action request failed');
        }
        if (outputSchema === ManagedMachinePresetListResultV1Schema) return outputSchema.parse(response.data);
        return settleAccountServerActionHttpOutput({ data: response.data, outputSchema, sideEffectClass });
      };
      if ('capture' in actionInput) {
        if (actionContext.externalActionCredential && !actionContext.externalActionExecutionAuthorization) {
          return externalTransportUnsupported(actionContext);
        }
        const { executeCliManagedMachinePresetCapture } = await import('@/machines/managed/presetAuthoring');
        return executeCliManagedMachinePresetCapture(actionInput, actionContext, {
          credentials: input.credentials?.token === input.token ? input.credentials : { token: input.token, encryption: null },
          serverUrl: serverHttpBaseUrl, create: send,
        });
      }
      return send(actionInput);
    },
    machinePoolAction: async ({ actionId, input: actionInput, context: actionContext, signal }) => {
      const mismatch = await accountServerTargetMismatch(actionContext);
      if (mismatch) return mismatch;
      const path = machinePoolActionEndpointPathV1(actionId);
      let body: MachinePoolWireInputV1 = MachinePoolWireInputSchemasV1[actionId].parse(actionInput);
      const pool = actionId === 'machines.pools.resolve' ? MachinePoolWireInputSchemasV1[actionId].parse(actionInput) : undefined;
      if (pool && 'requestKey' in pool
        && (pool.purpose === undefined || pool.purpose === 'session')
        && pool.repository && pool.localRepositoryMachineIds === undefined) {
        const homeId = serverIdentityId ?? serverId;
        const authorization = actionContext.externalActionExecutionAuthorization;
        if (actionContext.externalActionCredential && !authorization) return externalTransportUnsupported(actionContext);
        const observation = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readProjectAccountRowsObservation({
          ...(authorization ? { authorization, effectActionId: actionId } : { credentials }),
          serverId: homeId, signal, selection: { kinds: ['workspace-ref'], serverId: homeId },
        }));
        body = { ...pool, localRepositoryMachineIds: deriveLocalRepositoryMachineIdsForRepositoryV1(
          observation.snapshot.workspaceRefs.filter(ref => ref.serverId === homeId), pool.repository,
        ) };
      }
      const root = actionContext.externalActionExecutionAuthorization?.binding.actionId;
      const effectActionId = actionId === MACHINE_POOL_GET_ACTION_ID_V1 && root === MACHINE_POOL_UPDATE_ACTION_ID_V1
        ? root : actionId;
      const requestHeaders = resolveRequestHeaders({
        context: actionContext,
        effectActionId,
        method: 'POST',
        path,
        body,
      });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      // A write settles this first: a refusal afterwards would call a saved group failed, and a retry would add another.
      const writes = actionId === MACHINE_POOL_CREATE_ACTION_ID_V1 || actionId === MACHINE_POOL_UPDATE_ACTION_ID_V1;
      const writeCustody = writes ? await resolveAccountArtifactCustody(actionContext) : null;
      if (writeCustody && !writeCustody.ok) return writeCustody;
      const dispatch = await dispatchAccountServerActionHttpRequest({
        headers: requestHeaders.headers,
        method: 'POST',
        path,
        body,
        ...(signal ? { signal } : {}),
        sideEffectClass: getActionSpec(actionId).sideEffectClass,
      });
      if (!dispatch.ok) return dispatch;
      const { response } = dispatch;
      if (isAuthenticationStatus(response.status)) {
        throw createAuthenticationHttpStatusError(response.status, `Authentication failed while executing Machine Pool Action (${response.status})`, response.data);
      }
      if (response.status >= 400) {
        const error = MachinePoolErrorV1Schema.safeParse(response.data);
        if (error.success) {
          return { ok: false, errorCode: error.data.code, error: error.data.code, details: error.data };
        }
        if (response.status === 404) {
          return {
            ok: false,
            errorCode: 'unsupported_action',
            error: `unsupported_action:${actionId}`,
          };
        }
        throw createHttpStatusError(response.status, `Failed to execute Machine Pool Action (${response.status})`);
      }
      const wire = settleAccountServerActionHttpOutput({
        data: response.data,
        outputSchema: MachinePoolWireOutputSchemasV1[actionId],
        sideEffectClass: getActionSpec(actionId).sideEffectClass,
      });
      if ('ok' in wire && wire.ok === false) return wire;
      if (!('pool' in wire) && !('pools' in wire)) return wire;
      const openAnswer = async () => {
        let opened: Awaited<ReturnType<typeof openMachinePoolActionOutputV1>>;
        if ('pools' in wire && wire.pools.length === 0) {
          opened = { ...wire, pools: [] };
        } else {
          const custody = writeCustody ?? await resolveAccountArtifactCustody(actionContext);
          if (!custody.ok) return custody;
          const authorization = resolveRequestHeaders({ context: actionContext, effectActionId,
            method: 'GET', path: '/v1/account/encryption/currentness' });
          if (!authorization.ok) return externalActionHeaderRefusalFailure(authorization);
          const storage = await resolveCliAccountContentStorageContext({ credentials: custody.credentials, serverBaseUrl: custody.endpoint,
            authorizationHeaders: authorization.headers, ...(signal ? { signal } : {}) });
          const readHistory = getActionSpec(effectActionId).sideEffectClass === 'read' ? storage.readPredecessorHistory : undefined;
          const history = readHistory ? createRecoverySelectedResealHistoryReader(readHistory) : undefined;
          try {
            opened = await openMachinePoolActionOutputV1(wire, view => openCliMachinePoolPrivateView({
              view, accountContentEncryptionMode: storage.mode, encryption: storage.mode === 'e2ee' ? storage.encryption : null, history,
            }));
          } finally {
            history?.dispose();
          }
        }
        if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
          return { ok: false as const, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
        }
        signal?.throwIfAborted();
        return opened ?? { ok: false as const, errorCode: 'private_label_unavailable', error: 'private_label_unavailable' };
      };
      if (!writes) return await openAnswer();
      // The group is saved by now, so a failure to open its name says so.
      const answer = await openAnswer().catch(() => (
        { ok: false as const, errorCode: 'private_label_unavailable', error: 'private_label_unavailable' }));
      return 'ok' in answer && answer.ok === false ? { ...answer, effectAttempted: true } : answer;
    },
    readAccountErasureReview: async ({ accountId, context }) => {
      const actor = readAccountIdFromToken(input.token);
      const requester = context.externalActionExecutionAuthorization?.binding.accountId ?? context.runtimeAccountId;
      if (requester && requester !== accountId) return null;
      if (actor !== accountId) return requester ? accountErasureReviewUnavailable() : null;
      const mismatch = await accountServerTargetMismatch(context);
      if (mismatch) return mismatch;
      if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
        return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
      }
      try {
        const response = await axios.get<unknown>(`${serverHttpBaseUrl}${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}`, {
          params: { teamContentItems: ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1 },
          headers: { Authorization: `Bearer ${input.token}` }, timeout: 15_000, signal: context.signal,
        });
        const preview = AccountErasurePreviewResponseV1Schema.safeParse(response.data);
        if (!preview.success) return accountErasureReviewUnavailable();
        const retiringTeamItems = new Set((preview.data.teamEnvironmentsLosingContent ?? []).flatMap(row => 'artifactId' in row ? [row.artifactId] : []));
        const review = await openAccountErasureReviewV1(preview.data, ids => runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
          const { createCredentialedAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
          const store = createCredentialedAccountArtifactStore(credentials);
          const headers = await store.readHeaders(ids, { signal: context.signal, prepareRecipients: false });
          return headers.flatMap(result => {
            const artifact = result.status === 'fulfilled' ? result.value : null;
            return artifact && !artifact.availability && typeof artifact.bodyVersion === 'number'
              && (artifact.ownerAccountId === actor || retiringTeamItems.has(artifact.artifactId))
              ? [{ artifactId: artifact.artifactId, header: artifact.header,
                revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } }] : [];
          });
        }));
        context.signal?.throwIfAborted();
        if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
          return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
        }
        return review;
      } catch (error) {
        context.signal?.throwIfAborted();
        const { kind } = classifyServerEndpointError(error);
        return kind === 'network' || kind === 'timeout'
          ? { ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' } : accountErasureReviewUnavailable();
      }
    },
    /**
     * The Home family over the Home this process is already bound to. The Action
     * input names Home-local ids only, so nothing here selects a Home; the
     * configured endpoint and the signed Account credential do, and the Home's
     * own transaction remains the authority for every governance decision.
     */
    homeDomainAction: async ({ actionId, input: actionInput, preparedRequest, context: actionContext, signal, archiveSession, reviewCommentScope }) => {
      const mismatch = await accountServerTargetMismatch(actionContext);
      if (mismatch) return mismatch;
      if (isCommunityIndexPublisherActionIdV1(actionId)) {
        const connected = splitCommunityIndexPublisherRequestV1(actionInput);
        if (connected) {
          if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
            return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
          }
          const { executeCliConnectedCommunityIndexPublisher } = await import('@/api/communityIndexPublisher');
          const result = await executeCliConnectedCommunityIndexPublisher({
            destination: connected.destination, request: bindHomeDomainActionHttpRequestV1(actionId, connected.payload),
            happyHomeDir: configuration.happyHomeDir,
            requesterAccountId: actionContext.externalActionExecutionAuthorization?.binding.accountId
              ?? actionContext.externalActionCredential?.accountId ?? actionContext.runtimeAccountId,
            home: { endpoint: serverHttpBaseUrl, ...(serverIdentityId ? { serverIdentityId } : {}), token: input.token },
            ...(signal ? { signal } : {}),
          });
          if (result && typeof result === 'object' && 'ok' in result && result.ok === false) return result;
          return settleAccountServerActionHttpOutput({ data: result,
            outputSchema: homeDomainActionOutputSchemaV1(actionId), sideEffectClass: getActionSpec(actionId).sideEffectClass });
        }
      }
      let certificateGateway: string | null = null;
      if (actionId === 'home.mtls.test') {
        const unavailable = { status: 'unavailable', reason: 'connection_required' };
        if (actionContext?.surface !== 'cli' || actionContext.authority !== 'present_user'
          || actionContext.externalActionCredential || actionContext.externalActionExecutionAuthorization) return unavailable;
        const snapshot = serverIdentityId ? undefined : await input.resolveServerFeaturesSnapshot?.();
        const authenticatedSnapshot = snapshot?.status === 'ready' && snapshot.provenance === 'authenticated'
          ? snapshot : undefined;
        const observedIdentity = serverIdentityId ?? normalizeServerIdentityIdCapability(
          authenticatedSnapshot?.features.capabilities.serverIdentity?.serverIdentityId,
        );
        if (!observedIdentity) return unavailable;
        const { resolveCliHomeCertificateTarget } = await import('@/auth/resolveCliHomeCertificateTarget');
        const certificateTarget = await resolveCliHomeCertificateTarget({
          serverId,
          serverIdentityId: observedIdentity,
          verifiedEndpointUrl: authenticatedSnapshot?.observedServerUrl,
          ...(signal ? { signal } : {}),
        });
        if (certificateTarget.status !== 'ready') {
          return certificateTarget.gatewayUrl ? {
            ok: false, errorCode: 'connection_required',
            error: `connection_required: ${certificateTarget.gatewayUrl}`, details: { gatewayUrl: certificateTarget.gatewayUrl },
          } : unavailable;
        }
        certificateGateway = certificateTarget.applicationUrl;
      }
      // Both ordinary Home Actions and sealed Review transport use this HTTP settlement owner.
      const requestHome = async (request: Readonly<{ method: string; path: string; body?: unknown }>,
        outputSchema: z.ZodMiniType, sideEffectClass: ReturnType<typeof getActionSpec>['sideEffectClass'],
        acceptProjection?: string): Promise<unknown> => {
        if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
          return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
        }
        const labelActionId = actionContext.presentUserApproval?.actionId
          ?? actionContext.externalActionExecutionAuthorization?.binding.actionId;
        const binding = actionContext.externalActionExecutionAuthorization?.binding;
        // The metadata check runs inside the comment Action with the same native Account sign-in.
        // A signed comment operation is not itself a proof for the public review.get Action.
        const nativeCommentScopeRead = reviewCommentScope && actionId === REVIEW_GET_ACTION_ID_V1
          && sideEffectClass === 'read' && !actionContext.externalActionCredential
          && binding && 'authentication' in binding
          && (binding.authentication.kind === 'account' || binding.authentication.kind === 'terminal')
          && binding.sessionActionOrigin && binding.accountId === actionContext.runtimeAccountId
          && binding.accountId === readAccountIdFromToken(input.token);
        let requestContext = nativeCommentScopeRead ? { ...actionContext, externalActionExecutionAuthorization: undefined } : actionContext;
        if (actionContext.actionCaller?.kind === 'workflowRun' && !binding && !actionContext.externalActionCredential
          && isDeploymentVersionWorkflowEffectActionIdV1(actionId)) {
          const { machineId, externalActionMachineInstallationId: installationId,
            externalActionMachineRequestPrivateKey: privateKey, isCredentialCurrent } = input;
          const refused = { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
          if (!machineId || !serverIdentityId || !installationId || !privateKey || input.credentials?.token !== input.token) return refused;
          const target = { kind: 'machine' as const, machineId };
          const { prepareInstalledWorkflowActionAuthorizationResult } = await import('./installedWorkflowActionAuthorization');
          const prepared = await prepareInstalledWorkflowActionAuthorizationResult({
            credentials: input.credentials, context: signal ? { ...actionContext, signal } : actionContext,
            actionId, input: actionInput, target, machineId, serverId, serverIdentityId, serverHttpBaseUrl, installationId, privateKey,
            ...(isCredentialCurrent ? { isCurrent: async () => await isCredentialCurrent() } : {}),
          });
          if (!prepared) return refused;
          if ('ok' in prepared) return projectExternalActionIssuerFailure(prepared, refused.errorCode);
          requestContext = { ...actionContext, externalActionExecutionAuthorization: prepared.authorization, externalActionTarget: target };
        }
        const requestHeaders = resolveRequestHeaders({
          context: requestContext,
          effectActionId: actionId === TEAM_CREDENTIAL_GET_ACTION_ID_V1 && labelActionId
            && isTeamCredentialRetainedLabelActionIdV1(labelActionId) ? labelActionId : actionId,
          method: request.method,
          path: request.path,
          ...(request.body === undefined ? {} : { body: request.body }),
        });
        if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
        const accept = acceptProjection ?? leveledSessionSettingsHttpProjectionForOutputSchemaV1(outputSchema);
        const dispatch = await dispatchAccountServerActionHttpRequest({
          headers: sideEffectClass === 'read' && input.homeReadOrigin
            ? { ...requestHeaders.headers, ...requestOriginHeaders(input.homeReadOrigin) }
            : requestHeaders.headers,
          method: request.method,
          path: request.path,
          ...(request.body === undefined ? {} : { body: request.body }),
          ...(signal ? { signal } : {}),
          ...(accept ? { accept } : {}),
          ...(certificateGateway ? { exactEndpointUrl: certificateGateway } : {}),
          ...(actionId === TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1 && input.credentialEntitlementReadTimeoutMs !== undefined
            ? { timeoutMs: input.credentialEntitlementReadTimeoutMs } : {}),
          sideEffectClass,
        });
        if (!dispatch.ok) return dispatch;
        // Reads require current custody before disclosure. A committed mutation's
        // acknowledgement remains true even if its original Account retires.
        if (sideEffectClass === 'read'
          && input.isCredentialCurrent && !await input.isCredentialCurrent()) {
          return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
        }
        const { response } = dispatch;
        if (response.status >= 400) {
          // The Home completed the transaction and confirmed that every attempt
          // rolled back. This is a definite typed failure, never response-loss
          // ambiguity for the already-issued mutation.
          const confirmedRollback = readHomeDomainConfirmedRollbackV1(response.status, response.data);
          if (confirmedRollback) {
            return { ok: false, errorCode: confirmedRollback.code, error: confirmedRollback.code };
          }
          // A Home that named its refusal is answering, not failing — including a
          // 403 that carries a governance code, which is an authorization outcome
          // rather than a broken credential.
          const named = readHomeDomainActionErrorV1(response.data);
          if (named) {
            const refusal = { ok: false, errorCode: named.code,
              error: describeHomeDomainRefusalV1(named.code), details: named.actionDetails ?? named.details };
            return sideEffectClass === 'read' ? refusal : projectConfirmedHomeActionRefusal(refusal, response.status);
          }
          if (isAuthenticationStatus(response.status)) {
            throw createAuthenticationHttpStatusError(
              response.status,
              `Authentication failed while executing Home Action (${response.status})`,
              response.data,
            );
          }
          // An older or feature-disabled Home has no such operation at all.
          if ([404, 405, 501].includes(response.status)) {
            return {
              ok: false,
              errorCode: 'unsupported_action',
              error: `unsupported_action:${actionId}`,
            };
          }
          throw createHttpStatusError(response.status, `Failed to execute Home Action (${response.status})`);
        }
        if (outputSchema === PublicProfileOwnerReadV1Schema) return publicProfileOwnerAnswer.parse(response.data);
        return settleAccountServerActionHttpOutput({
          data: response.data,
          outputSchema,
          sideEffectClass,
        });
      };
      const captureOrganizationDisplay = async () => {
        const authorization = actionContext.externalActionExecutionAuthorization;
        const capture = { serverHttpBaseUrl, isCurrent: input.isCredentialCurrent, signal };
        const needsContent = doesExternalActionConsumeRequesterAccountContentV1({ actionId, input: actionInput,
          target: actionContext.externalActionTarget });
        if (needsContent && input.credentials && 'encryptionUnavailable' in input.credentials && input.credentials.encryptionUnavailable) {
          throw createActionExecuteFailureError(input.credentials.encryptionUnavailable);
        }
        if (!authorization && !actionContext.externalActionCredential) {
          return captureSessionOrganizationDisplayHost({ ...capture, token: input.token, credentials: input.credentials });
        }
        const authorizationHeaders = requireExternalActionHeaders(resolveRequestHeaders({ context: actionContext,
          effectActionId: actionId, method: 'GET', path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 }));
        const custody = authorization && requireSignedRequesterAccountContentCredentials(authorization);
        const requester = readRequesterAccountActionContext(authorization);
        const token = custody?.ok ? custody.credentials.token : authorization?.token ?? '';
        const display = await captureSessionOrganizationDisplayHost({ ...capture, token, authorizationHeaders,
          credentials: custody?.ok ? custody.credentials : { token, encryption: null },
          admittedCurrentness: requester?.accountEncryptionCurrentness });
        if (custody && !custody.ok && needsContent && display.accountEncryptionMode === 'e2ee') {
          throw createActionExecuteFailureError(custody);
        }
        return display;
      };
      if (isSessionSectionActionIdV1(actionId)) {
        const sectionCreateFolderId = actionId === 'session.folders.create' && actionContext.actionRequestId
          ? `folder_${createHash('sha256').update(`session.folders.create\0${actionContext.actionRequestId}`).digest('hex').slice(0, 32)}`
          : null;
        const assertCurrent = async () => {
          if (signal?.aborted || (input.isCredentialCurrent && !await input.isCredentialCurrent())) {
            throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
          }
        };
        // Capture Account mode/material once, only when this invocation needs it.
        let displayPromise: ReturnType<typeof captureSessionOrganizationDisplayHost> | undefined;
        const getDisplay = () => displayPromise ??= captureOrganizationDisplay();
        const request = async <TSchema extends z.ZodMiniType>(method: string, path: string, schema: TSchema, body?: unknown): Promise<z.output<TSchema> | ActionExecuteFailure> => {
          const headers = resolveRequestHeaders({ context: actionContext, effectActionId: actionId, method, path,
            ...(body === undefined ? {} : { body }) });
          if (!headers.ok) return externalActionHeaderRefusalFailure(headers);
          const sideEffectClass = method === 'GET' ? 'read' : 'external';
          const dispatch = await dispatchAccountServerActionHttpRequest({ headers: headers.headers, method, path,
            ...(body === undefined ? {} : { body }), ...(signal ? { signal } : {}), sideEffectClass });
          if (!dispatch.ok) return dispatch;
          const { response } = dispatch;
          if (response.status >= 400) {
            const rollback = readHomeDomainConfirmedRollbackV1(response.status, response.data);
            if (rollback) return { ok: false, errorCode: rollback.code, error: rollback.code };
            const named = readHomeDomainActionErrorV1(response.data);
            if (named) return { ok: false, errorCode: named.code, error: named.code };
            const error = z.strictObject({ error: z.string() }).safeParse(response.data);
            if (error.success) return { ok: false, errorCode: error.data.error, error: error.data.error };
            if (isAuthenticationStatus(response.status)) throw createAuthenticationHttpStatusError(response.status, 'Section authentication failed', response.data);
            if ([404, 405, 501].includes(response.status)) {
              return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
            }
            throw createHttpStatusError(response.status, 'Section Action request failed', readServerRefusalCode(response.data) ?? undefined);
          }
          return settleAccountServerActionHttpOutput({ data: response.data, outputSchema: schema, sideEffectClass });
        };
        return executeSessionSectionActionV1(actionId, actionInput, {
          assertCurrent,
          allocateFolderId: () => sectionCreateFolderId ?? `folder_${randomUUID().replaceAll('-', '')}`,
          archiveSession,
          readWorkspaceRefs: async () => {
            const authorization = actionContext.externalActionExecutionAuthorization;
            if (authorization) {
              const { binding } = authorization;
              // A key for named targets, or a custodian's Machine, may not list the requester's checkouts: stamps alone then decide.
              const listsOwnCheckouts = authorization.requesterAccountProjection && binding.custodianAccountId === binding.accountId
                && ('authentication' in binding || binding.grant.targets === null);
              if (!decidesSessionSectionProjectV1(actionId)
                || actionId !== 'session.folders.reorder' && !listsOwnCheckouts) return [];
              const homeId = binding.serverIdentityId;
              const observation = await readProjectAccountRowsObservation({
                authorization, effectActionId: actionId, serverId: homeId, signal,
                selection: { kinds: ['workspace-ref'], serverId: homeId },
              }).catch((error: unknown) => {
                const failure = parseActionExecuteFailure(error);
                if (failure) throw createActionExecuteFailureError({ ...failure, effectAttempted: false });
                const code = readActionErrorCodeV1(error);
                if (!code) throw error;
                throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, effectAttempted: false,
                  failureCause: projectActionFailureCauseV1(error, 'project_rows.read') });
              });
              await assertCurrent();
              return observation.snapshot.workspaceRefs;
            }
            if (actionContext.externalActionCredential) return [];
            const observation = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readProjectAccountRowsObservation({
              credentials, serverId: serverIdentityId ?? serverId, signal, selection: { kinds: ['workspace-ref'] },
            }));
            await assertCurrent();
            return observation.snapshot.workspaceRefs;
          },
          readSessionProjects: async (sessionIds: readonly string[]) => {
            const display = await getDisplay();
            const snapshots = await fetchSessionSnapshotsBatch({ token: display.credentials.token, serverUrl: serverHttpBaseUrl, sessionIds, signal,
              resolveAuthorizationHeaders: request => requireExternalActionHeaders(resolveRequestHeaders({
                context: actionContext, effectActionId: actionId, ...request,
              })),
            });
            await assertCurrent();
            return new Map([...snapshots].flatMap(([sessionId, snapshot]) => {
              if (snapshot.detail?.status !== 200) return [];
              const row = snapshot.detail.body.session;
              const { metadata } = readSessionPresentationContent({ credentials: display.credentials,
                accountEncryptionMode: display.accountEncryptionMode, rawSession: row });
              return [[sessionId, readSessionFolderProjectFactsV1({ serverId: serverIdentityId ?? serverId,
                projectKey: row.projectKey, metadata })] as const];
            }));
          },
          readSnapshot: async requested => {
            const parsed = SessionOrganizationSnapshotRequestSchema.parse(requested);
            const query = new URLSearchParams();
            for (const [key, value] of Object.entries(parsed)) {
              if (Array.isArray(value)) { if (value.length) query.set(key, value.join(',')); }
              else if (value !== undefined) query.set(key, String(value));
            }
            const result = await request('GET', `/v2/session-organization?${query}`, SessionOrganizationSnapshotResponseSchema);
            if ('ok' in result) return result;
            const folders = result.snapshot.folders.length
              ? await (await getDisplay()).openFolders(result.snapshot.folders) : [];
            return { folders, folderAssignments: result.snapshot.folderAssignments };
          },
          upsertFolder: async folder => {
            const display = await getDisplay();
            const result = await request('POST', '/v2/session-organization/folders', CreateOrUpdateSessionOrganizationFolderResponseSchema,
              display.prepareFolderInput(folder));
            return 'ok' in result ? result : display.openFolder(result.folder);
          },
          deleteFolder: folder => request('DELETE', `/v2/session-organization/folders/${encodeURIComponent(folder.folderId)}`,
            DeleteSessionOrganizationFolderResponseSchema, folder),
          setAssignments: (sessionIds, folderId) => request('POST', SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1,
            SessionOrganizationBatchResponseV1Schema, { sessionIds: [...sessionIds], op: { kind: 'folder', request: { folderId } } }),
          setWorkflowAssignment: async (entityId, folderId) => {
            const written = await request('POST', SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, SessionOrganizationBatchResponseV1Schema,
              { sessionIds: [entityId], op: { kind: 'folder', request: { entityKind: 'workflow', folderId } } });
            if ('ok' in written) return written;
            const entry = readSessionOrganizationBatchResponseV1([entityId], written)?.results[0];
            if (!entry) return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
            if (!entry.ok) return { ok: false, errorCode: entry.error, error: entry.error };
            const result = SetWorkflowFolderAssignmentResponseV1Schema.safeParse(entry.result);
            return result.success ? result.data : { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
          },
        });
      }
      if (isReviewHumanActionIdV1(actionId)) {
        const accountId = actionContext.runtimeAccountId ?? readAccountIdFromToken(credentials.token);
        if (!accountId) return { ok: false, errorCode: 'review_verdict_content_unavailable', error: 'review_verdict_content_unavailable' };
        try {
          const opened = await executeCliReviewHumanAction({ actionId, input: actionInput, accountId, credentials,
            serverHttpBaseUrl, ...(signal ? { signal } : {}),
            authorizationHeaders: async request => requireExternalActionHeaders(resolveRequestHeaders({
              context: actionContext, effectActionId: actionId, ...request,
            })),
            request: async (method, path, body) => {
              const result = await requestHome({ method, path, ...(body === undefined ? {} : { body }) },
                ReviewHumanStateV1Schema, method === 'GET' ? 'read' : getActionSpec(actionId).sideEffectClass);
              const failure = parseActionExecuteFailure(result);
              if (failure) throw createActionExecuteFailureError(failure);
              return result;
            },
          });
          if (getActionSpec(actionId).sideEffectClass === 'read'
            && input.isCredentialCurrent && !await input.isCredentialCurrent()) {
            return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
          }
          return opened;
        } catch (error) {
          const failure = parseActionExecuteFailure(error)
            ?? parseActionExecuteFailure(error instanceof Error ? error.cause : undefined);
          if (failure) return failure;
          throw error;
        }
      }
      // Assignment acknowledgements contain only ids, not private display
      // envelopes. Do not capture keys or project them as inventory snapshots.
      const organizationDisplay = isSessionOrganizationTagDisplayActionIdV1(actionId) ? await captureOrganizationDisplay() : null;
      let organizationInput = organizationDisplay?.prepareInput(actionId, actionInput) ?? actionInput;
      if (actionId === 'session.tags.create' && organizationDisplay) {
        const prepared = await organizationDisplay.prepareTagCreate(actionInput, async () => {
          const result = await requestHome({ method: 'GET', path: '/v2/session-organization?includeFolders=false&includeLabels=false' },
            SessionOrganizationSnapshotResponseSchema, 'read');
          const refusal = parseActionExecuteFailure(result);
          if (refusal) throw createActionExecuteFailureError(refusal);
          return SessionOrganizationSnapshotResponseSchema.parse(result).snapshot.tags;
        }).catch(error => {
          const refusal = parseActionExecuteFailure(error) ?? parseActionExecuteFailure(error instanceof Error ? error.cause : undefined);
          if (refusal) return refusal;
          throw error;
        });
        if ('ok' in prepared) return prepared;
        await organizationDisplay.assertCurrent();
        if (prepared.kind === 'existing') return organizationDisplay.projectOutput(actionId, { tag: prepared.tag });
        organizationInput = prepared.request;
      }
      const authorization = actionContext.externalActionExecutionAuthorization;
      const reviewRead = actionId === REVIEW_GET_ACTION_ID_V1 ? ReviewGetRequestV1Schema.parse(actionInput) : undefined;
      const sealedReview = reviewRead && isSealedLimitedTokenReviewIdV1(reviewRead.reviewId)
        && isProvenLimitedTokenReview(authorization, actionId)
        ? { binding: authorization.binding, reviewId: reviewRead.reviewId } : undefined;
      // The daemon verifies the Review namespace before using its installed content keys.
      if (sealedReview && !matchesSealedLimitedTokenReviewIdV1(sealedReview.binding, sealedReview.reviewId)) {
        return { ok: false, errorCode: 'review_not_found', error: 'review_not_found' };
      }
      const request = preparedRequest ? bindPublicProfilePreparedHttpRequestV1(actionId, preparedRequest)
        : bindHomeDomainActionHttpRequestV1(actionId, organizationInput);
      await organizationDisplay?.assertCurrent();
      const acceptProjection = reviewRead && !reviewRead.includeRoundEvidence && !sealedReview && !reviewCommentScope
        ? REVIEW_GET_FINDINGS_HTTP_PROJECTION_V1 : undefined;
      const answered = await requestHome(request, homeDomainActionOutputSchemaV1(actionId, preparedRequest),
        getActionSpec(actionId).sideEffectClass, acceptProjection);
      const refusal = parseActionExecuteFailure(answered);
      // This Action is one Home request, and the Home refused the caller before running it.
      const settled = refusal?.errorCode === 'present_user_required' && refusal.effectAttempted !== true
        ? { ...refusal, effectAttempted: false } : answered;
      if (reviewRead) {
        if (reviewRead.includeRoundEvidence) {
          if (!refusal && input.isCredentialCurrent && !await input.isCredentialCurrent()) {
            return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
          }
          // The exact-round reader opens the admitted body using the requester's own Artifact codec.
          return settled;
        }
        const { createCredentialedAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
        const installed = input.installedReviewCredentials;
        const requester = authorization?.binding.accountId ?? actionContext.runtimeAccountId;
        const store = sealedReview && installed && requester === readAccountIdFromToken(installed.token)
          ? createCredentialedAccountArtifactStore(installed, {
            serverIdentityId: sealedReview.binding.serverIdentityId, getAccountEncryptionMode: async () => 'e2ee',
          }) : undefined;
        if (sealedReview && !store && !refusal) {
          return { ok: false, errorCode: 'artifact_content_unavailable', error: 'artifact_content_unavailable' };
        }
        const opened = await openReviewGetHeaderV1(settled, async header => {
          if (!store && requester && requester !== readAccountIdFromToken(credentials.token)) return null;
          const plain = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
            (store ?? createCredentialedAccountArtifactStore(credentials)).openHeader(header, signal));
          return sealedReview && !isReviewArtifactHeaderV1(plain, sealedReview.reviewId) ? null : plain;
        });
        let result = opened;
        const detail = ReviewGetResponseV1Schema.safeParse(opened);
        if (store && sealedReview && installed && detail.success && detail.data.contentArtifact) {
          const { contentArtifact, ...answer } = detail.data;
          const content = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.openAdmittedContent(contentArtifact, signal));
          if (content?.artifactId !== sealedReview.reviewId) {
            return { ok: false, errorCode: 'artifact_content_unavailable', error: 'artifact_content_unavailable' };
          }
          const [{ createCliReviewCommentActionExecutorFromCredentials }, { ReviewCommentListResponseV1Schema }] = await Promise.all([
            import('@/agent/reviews/comments/executor'), import('@happier-dev/protocol/reviews/comments/actions'),
          ]);
          const executeComments = createCliReviewCommentActionExecutorFromCredentials({ credentials: installed });
          const comments = ReviewCommentListResponseV1Schema.parse(await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
            executeComments('reviews.comments.list', { reviewId: sealedReview.reviewId, allPages: true }, signal ? { signal } : undefined)));
          result = { ...answer, reviewContent: { v: 1, rounds: openReviewArtifactV1(content).rounds },
            reviewFindings: comments.items.flatMap(comment => comment.finding ? [comment.finding] : []) };
        }
        if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
          return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
        }
        return result;
      }
      await organizationDisplay?.assertCurrent();
      if (organizationDisplay && !(settled !== null && typeof settled === 'object' && 'ok' in settled && settled.ok === false)) {
        return organizationDisplay.projectOutput(actionId, settled);
      }
      return settled;
    },
    sessionAccessAction: async ({ actionId, input: actionInput, context: actionContext, signal }) => {
      const mismatch = await accountServerTargetMismatch(actionContext);
      if (mismatch) return mismatch;
      const spec = getActionSpec(actionId);
      const mutation = spec.sideEffectClass !== 'none' && spec.sideEffectClass !== 'read';
      const publicRequest = bindSessionAccessActionHttpRequestV1(actionId, actionInput);
      let request = publicRequest;
      let localPublication: Awaited<ReturnType<typeof materializeSessionPublicLinkCreateBody>> | null = null;
      let retainedEnvelopeFallback = false;
      let repairActionId: 'session.access.layout.update' | undefined;
      if (actionId === 'session.public_link.create' && !publicRequest.updatesSessionPublicLink) {
        if (signal?.aborted) {
          return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        }
        if (input.isCredentialCurrent) {
          let credentialCurrent = false;
          try {
            credentialCurrent = await input.isCredentialCurrent();
          } catch {
            credentialCurrent = false;
          }
          if (!credentialCurrent) {
            return { ok: false, errorCode: 'session_access_stale_scope', error: 'session_access_stale_scope' };
          }
        }
        try {
          const materialized = await materializeSessionPublicLinkCreateBody({
            token: input.token,
            credentials: input.credentials,
            serverHttpBaseUrl,
            input: actionInput,
            ...(input.isCredentialCurrent ? { isCurrent: input.isCredentialCurrent } : {}),
            ...(signal ? { signal } : {}),
          });
          localPublication = materialized;
          const baseBody = publicRequest.body !== null && typeof publicRequest.body === 'object'
            ? publicRequest.body as Readonly<Record<string, unknown>>
            : {};
          request = {
            ...publicRequest,
            body: {
              ...baseBody,
              lookupId: materialized.lookupId,
              keyDerivation: materialized.keyDerivation,
              ...(materialized.encryptedDataKey !== undefined ? { encryptedDataKey: materialized.encryptedDataKey } : {}),
            },
          };
        } catch (error) {
          if (signal?.aborted || axios.isCancel(error)) {
            return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
          }
          if (error instanceof SessionPublicLinkEnvelopeHostError) {
            if (error.code === 'cancelled') {
              return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
            }
            if (error.code === 'not_authenticated') {
              throw createAuthenticationHttpStatusError(401, 'Session public-link Action authentication failed');
            }
            return { ok: false, errorCode: error.code, error: error.code };
          }
          if (isAuthenticationError(error)) {
            throw createAuthenticationHttpStatusError(401, 'Session public-link Action authentication failed');
          }
          return {
            ok: false,
            errorCode: 'session_access_request_failed',
            error: 'session_access_request_failed',
          };
        }
        if (signal?.aborted) {
          return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
        }
        if (input.isCredentialCurrent) {
          let credentialCurrent = false;
          try {
            credentialCurrent = await input.isCredentialCurrent();
          } catch {
            credentialCurrent = false;
          }
          if (!credentialCurrent) {
            return { ok: false, errorCode: 'session_access_stale_scope', error: 'session_access_stale_scope' };
          }
        }
      }
      try {
        if (actionId === 'session.access.context.set' && input.credentials?.token === input.token) {
          const { sessionId, primaryTeamId } = SetSessionAccessContextRequestV1Schema.parse(actionInput);
          if (primaryTeamId !== null) {
            await updateSessionShareStatement({ token: input.token, credentials: input.credentials,
              serverHttpBaseUrl, sessionId, change: { kind: 'add', subject: { kind: 'team', teamId: primaryTeamId } }, ...(signal ? { signal } : {}) });
          }
        }
        if (actionId === 'session.access.grant.set') {
          let serverFeaturesSnapshot: CliServerFeaturesSnapshot | undefined;
          try {
            serverFeaturesSnapshot = await input.resolveServerFeaturesSnapshot?.();
          } catch {
            // Feature discovery failure must not widen an older or unknown Home.
            serverFeaturesSnapshot = undefined;
          }
          const grantHomeIdentity = serverIdentityId ?? (serverFeaturesSnapshot?.status === 'ready'
            && serverFeaturesSnapshot.provenance === 'authenticated'
            ? normalizeServerIdentityIdCapability(serverFeaturesSnapshot.features.capabilities.serverIdentity?.serverIdentityId)
            : undefined);
          const materialized = await materializeSessionAccessGrantEnvelope({
            token: input.token,
            credentials: input.credentials,
            serverHttpBaseUrl,
            ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
            ...(grantHomeIdentity ? { serverIdentityId: grantHomeIdentity } : {}),
            input: actionInput,
            ...(input.isCredentialCurrent ? { isCurrent: input.isCredentialCurrent } : {}),
            ...(signal ? { signal } : {}),
          });
          const physicalInput = materialized.input;
          retainedEnvelopeFallback = !('atLeastView' in physicalInput && physicalInput.atLeastView)
            && materialized.retainedEnvelopeFallback;
          repairActionId = materialized.repairActionId;
          const accountEnvelopeInput = 'accountEnvelopeInput' in physicalInput
            ? physicalInput.accountEnvelopeInput
            : undefined;
          request = accountEnvelopeInput && publicRequest.body && typeof publicRequest.body === 'object'
            ? {
                ...publicRequest,
                body: {
                  ...publicRequest.body,
                  accountEnvelopeInput,
                },
              }
            : publicRequest;
        }
      } catch (error) {
        const code = signal?.aborted || axios.isCancel(error) ? 'cancelled'
          : error instanceof SessionAccessGrantEnvelopeHostError ? error.code : 'session_access_request_failed';
        return { ok: false, errorCode: code, error: describeSessionAccessRefusal(code, actionId === 'session.access.grant.set') };
      }
      if (actionId === 'session.access.grant.set' && input.isCredentialCurrent) {
        let credentialCurrent = false;
        try {
          credentialCurrent = await input.isCredentialCurrent();
        } catch {
          credentialCurrent = false;
        }
        if (!credentialCurrent) {
          return { ok: false, errorCode: 'session_access_stale_scope', error: 'session_access_stale_scope' };
        }
      }
      const requestHeaders = resolveRequestHeaders({
        context: actionContext,
        effectActionId: actionId,
        method: request.method,
        path: request.path,
        ...(request.body === undefined ? {} : { body: request.body }),
      });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      const dispatch = await dispatchAccountServerActionHttpRequest({
        headers: requestHeaders.headers,
        method: request.method,
        path: request.path,
        ...(request.body === undefined ? {} : { body: request.body }),
        ...(signal ? { signal } : {}),
        sideEffectClass: spec.sideEffectClass,
        ...(localPublication ? { replayAmbiguousOnce: true } : {}),
      });
      if (!dispatch.ok) return dispatch;
      const response = dispatch.response;
      if (response.status < 200 || response.status >= 300) {
        const confirmedRollback = readHomeDomainConfirmedRollbackV1(response.status, response.data);
        if (confirmedRollback) {
          return { ok: false, errorCode: confirmedRollback.code, error: confirmedRollback.code };
        }
        const body = response.data !== null && typeof response.data === 'object'
          ? response.data as Readonly<Record<string, unknown>>
          : null;
        const named = SessionAccessErrorCodeV1Schema.safeParse(body?.error);
        if (named.success) {
          const code = retainedEnvelopeFallback && named.data === 'recipient_envelope_required'
            ? 'session_data_key_unavailable'
            : named.data;
          if (code === 'session_data_key_unavailable' && repairActionId) {
            return { ok: false, errorCode: code, error:
              `${code}: this Session uses the legacy metadata layout. Run ${repairActionId} for it, then share again.` };
          }
          return { ok: false, errorCode: code, error: describeSessionAccessRefusal(code, actionId === 'session.access.grant.set') };
        }
        if (actionId === 'session.access.grant.set') {
          const refusal = projectSessionAccessGrantCredentialRefusalV1(response.status, body);
          if (refusal) return refusal;
        }
        if (actionId === 'session.public_link.remove' && response.status === 404 && body?.error === 'Share not found') {
          return spec.outputSchema?.parse({ changed: false }) ?? { changed: false };
        }
        if ([404, 405, 501].includes(response.status)) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        if (isAuthenticationStatus(response.status)) {
          throw createAuthenticationHttpStatusError(response.status, 'Session access Action authentication failed', response.data);
        }
        throw createHttpStatusError(response.status, 'Session access Action request failed');
      }
      try {
        if (actionId === 'session.public_link.remove') {
          PublicShareDeleteHttpResponseSchema.parse(response.data);
          return spec.outputSchema?.parse({ changed: true }) ?? { changed: true };
        }
        if (publicRequest.updatesSessionPublicLink) return projectSessionPublicLinkUpdateActionResultV1(response.data);
        if (actionId === 'session.public_link.get' || actionId === 'session.public_link.create') {
          const projected = localPublication
            ? projectSessionPublicLinkCreateActionResultV1(response.data, localPublication,
                SessionPublicLinkCreateActionInputV1Schema.parse(actionInput).networkOff === true)
            : projectSessionPublicLinkActionResultV1(response.data);
          const result = spec.outputSchema?.parse(projected) ?? projected;
          if (localPublication && input.onPublicLinkIssued) {
            if (!projected || !('url' in projected) || typeof projected.url !== 'string') throw new Error('public_link_publication_unconfirmed');
            try {
              await input.onPublicLinkIssued({ lookupId: localPublication.lookupId, secret: localPublication.secret, shareId: projected.id,
                url: projected.url, audience: 'anonymous' });
            } catch {
              // Local publication notification failed after a valid Home
              // acknowledgement; do not misdiagnose it as a schema failure.
              return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
            }
            return projectSessionPublicLinkCreateActionResultV1(response.data, localPublication,
              SessionPublicLinkCreateActionInputV1Schema.parse(actionInput).networkOff === true, true);
          }
          return result;
        }
        const removalResult = actionId === 'session.access.grant.remove'
          ? RemoveSessionAccessGrantResponseV1Schema.parse(response.data) : null;
        const result = removalResult ?? spec.outputSchema?.parse(response.data) ?? response.data;
        if ((removalResult || actionId === 'session.access.context.set')
          && input.credentials?.token === input.token) {
          const removal = removalResult ? RemoveSessionAccessGrantRequestV1Schema.parse(actionInput) : null;
          // A guarded no-op can leave a stronger grant in place. Keep its sealed statement.
          if (removal?.onlyUnapprovedView && removalResult?.changed === false) return result;
          const sessionId = removal?.sessionId ?? SetSessionAccessContextRequestV1Schema.parse(actionInput).sessionId;
          const change = removal?.subject.kind === 'account'
            ? { kind: 'withdrawAccount' as const, accountId: removal.subject.accountId } : 'retainTeams';
          // The access change is acknowledged. A failed statement update cannot undo it.
          try {
            await updateSessionShareStatement({ token: input.token, credentials: input.credentials,
              serverHttpBaseUrl, sessionId, change, ...(signal ? { signal } : {}) });
          } catch (error) {
            const errorCode = signal?.aborted || axios.isCancel(error) ? 'cancelled'
              : error instanceof SessionAccessGrantEnvelopeHostError ? error.code : 'session_metadata_update_failed';
            return withActionFailureCauseDiagnostic(result as object,
              { ok: false, errorCode, error: 'The sealed Session share record could not be updated.' },
              'session.access.share_statement');
          }
        }
        return result;
      } catch (error) {
        if (!mutation) throw error;
        // A successful HTTP status proves that request bytes reached the Home,
        // but a malformed acknowledgement cannot prove whether its mutation
        // committed. Callers reconcile through the authoritative read owner;
        // this adapter neither retries nor fabricates an inverse operation.
        return accountHttpOutcomeUnknown('acknowledgement_schema');
      }
    },
    accountSignInsListAction: ({ input: actionInput, context, signal, includeCurrentSignInMachineAccess }) => executeAccountSignInsAction({
      actionId: ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, actionInput, context, signal, outputSchema: AccountSignInsListOutputSchema,
      includeCurrentSignInMachineAccess,
    }),
    accountSignInsRevokeAction: ({ input: actionInput, context, signal }) => executeAccountSignInsAction({
      actionId: ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, actionInput, context, signal, outputSchema: AccountSignInsRevokeOutputSchema,
    }),
    accountSignInsRevokeLegacyAction: ({ input: actionInput, context, signal }) => executeAccountSignInsAction({
      actionId: ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1, actionInput, context, signal, outputSchema: AccountSignInsRevokeOutputSchema,
    }),
    accountSessionsSignOutEverywhereAction: async ({ input: actionInput, context: actionContext, signal }) => {
      const targetMismatch = await accountServerTargetMismatch(actionContext);
      if (targetMismatch) {
        throw Object.assign(new Error(targetMismatch.error), { code: targetMismatch.errorCode });
      }
      const spec = getActionSpec('account.sessions.signOutEverywhere');
      const body = AccountSessionsSignOutEverywhereActionInputV1Schema.parse(actionInput);
      const requestHeaders = resolveRequestHeaders({
        context: actionContext,
        effectActionId: 'account.sessions.signOutEverywhere',
        method: 'POST',
        path: ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1,
        body,
      });
      if (!requestHeaders.ok) {
        throw createAuthenticationHttpStatusError(401, 'Sign-out-everywhere Action authentication failed');
      }
      const dispatch = await dispatchAccountServerActionHttpRequest({
        headers: requestHeaders.headers,
        method: 'POST',
        path: ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1,
        body,
        ...(signal ? { signal } : {}),
        sideEffectClass: spec.sideEffectClass,
      });
      if (!dispatch.ok) {
        throw Object.assign(new Error(dispatch.error), { code: dispatch.errorCode });
      }
      const { response } = dispatch;
      if (response.status === 403 && readServerRefusalCode(response.data) === 'present_user_required') {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false });
      }
      if (isAuthenticationStatus(response.status)) {
        throw createAuthenticationHttpStatusError(response.status, 'Sign-out-everywhere Action authentication failed', response.data);
      }
      if (response.status < 200 || response.status >= 300) {
        throw createHttpStatusError(response.status, `Failed to execute sign-out-everywhere Action (${response.status})`);
      }
      return AccountSessionsSignOutEverywhereServerOutputV1Schema.parse(response.data);
    },
    accountApiTokensCreateAction: async ({ input: actionInput, context: actionContext, signal }) => {
      const targetMismatch = await accountServerTargetMismatch(actionContext);
      if (targetMismatch) return targetMismatch;
      const prepared = await prepareApiTokenBody('account.apiTokens.create', actionInput,
        signal ? { ...actionContext, signal } : actionContext);
      if (!prepared.ok) return prepared;
      const { body } = prepared;
      const requestHeaders = resolveRequestHeaders({
        context: actionContext,
        effectActionId: 'account.apiTokens.create',
        method: 'POST',
        path: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
        body,
      });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      await prepared.assertCurrent();
      return dispatchAccountApiTokenCreate(body, requestHeaders.headers, signal);
    },
    accountApiTokensUpdateAction: async ({ input: actionInput, context: actionContext, signal }) => {
      const targetMismatch = await accountServerTargetMismatch(actionContext);
      if (targetMismatch) return targetMismatch;
      const prepared = await prepareApiTokenBody('account.apiTokens.update', actionInput,
        signal ? { ...actionContext, signal } : actionContext);
      if (!prepared.ok) return prepared;
      return updateAccountApiToken('account.apiTokens.update', prepared.body, actionContext, signal, prepared.assertCurrent);
    },
    accountApiTokenApprovalProfileAction: async ({ input: { tokenId, profileId }, kind, context, signal }) => {
      const mismatch = await accountServerTargetMismatch(context);
      if (mismatch) return mismatch;
      const { custody, prepared } = await prepareOwnApprovalProfileUpdate(kind, profileId, context, signal);
      if (!custody) return prepared;
      if (!prepared.ok) return prepared;
      return updateAccountApiToken(
        kind === 'bind' ? ACCOUNT_API_TOKENS_APPROVAL_PROFILE_BIND_ACTION_ID_V1 : ACCOUNT_API_TOKENS_APPROVAL_PROFILE_RETRY_ACTION_ID_V1,
        { tokenId, profileUpdate: prepared.update }, context, signal, async () => {
          signal?.throwIfAborted();
          if (custody.isCurrent && !await custody.isCurrent()) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' });
          }
        },
      );
    },
    accountApiTokensListAction: async ({ input: actionInput, context: actionContext, signal }) => {
      const targetMismatch = await accountServerTargetMismatch(actionContext);
      if (targetMismatch) return targetMismatch;
      const spec = getActionSpec('account.apiTokens.list');
      const body = AccountApiTokensListActionInputV1Schema.parse(actionInput);
      const requestHeaders = resolveRequestHeaders({
        context: actionContext,
        effectActionId: 'account.apiTokens.list',
        method: 'POST',
        path: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
        body,
      });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      const dispatch = await dispatchAccountServerActionHttpRequest({
        headers: requestHeaders.headers,
        method: 'POST',
        path: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
        body,
        ...(signal ? { signal } : {}),
        sideEffectClass: spec.sideEffectClass,
      });
      if (!dispatch.ok) return dispatch;
      const failure = readAccountApiTokenHttpFailure(dispatch.response);
      if (failure) return failure;
      return settleAccountServerActionHttpOutput({
        data: dispatch.response.data,
        outputSchema: AccountApiTokensListActionOutputV1Schema,
        sideEffectClass: spec.sideEffectClass,
      });
    },
    accountApiTokensRevokeAction: async ({ input: actionInput, context: actionContext, signal }) => {
      const targetMismatch = await accountServerTargetMismatch(actionContext);
      if (targetMismatch) return targetMismatch;
      const spec = getActionSpec('account.apiTokens.revoke');
      const body = AccountApiTokensRevokeActionInputV1Schema.parse(actionInput);
      const requestHeaders = resolveRequestHeaders({
        context: actionContext,
        effectActionId: 'account.apiTokens.revoke',
        method: 'POST',
        path: ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
        body,
      });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      const dispatch = await dispatchAccountServerActionHttpRequest({
        headers: requestHeaders.headers,
        method: 'POST',
        path: ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
        body,
        ...(signal ? { signal } : {}),
        sideEffectClass: spec.sideEffectClass,
      });
      if (!dispatch.ok) return dispatch;
      const failure = readAccountApiTokenHttpFailure(dispatch.response);
      if (failure) return failure;
      return settleAccountServerActionHttpOutput({
        data: dispatch.response.data,
        outputSchema: AccountApiTokensRevokeActionOutputV1Schema,
        sideEffectClass: spec.sideEffectClass,
      });
    },
    accountApiTokensRevokeAllAction: async ({ input: actionInput, context: actionContext, signal }) => {
      const targetMismatch = await accountServerTargetMismatch(actionContext);
      if (targetMismatch) return targetMismatch;
      const spec = getActionSpec('account.apiTokens.revokeAll');
      const body = AccountApiTokensRevokeAllActionInputV1Schema.parse(actionInput);
      const requestHeaders = resolveRequestHeaders({
        context: actionContext,
        effectActionId: 'account.apiTokens.revokeAll',
        method: 'POST',
        path: ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1,
        body,
      });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      const dispatch = await dispatchAccountServerActionHttpRequest({
        headers: requestHeaders.headers,
        method: 'POST',
        path: ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1,
        body,
        ...(signal ? { signal } : {}),
        sideEffectClass: spec.sideEffectClass,
      });
      if (!dispatch.ok) return dispatch;
      const failure = readAccountApiTokenHttpFailure(dispatch.response);
      if (failure) return failure;
      return settleAccountServerActionHttpOutput({
        data: dispatch.response.data,
        outputSchema: AccountApiTokensRevokeAllActionOutputV1Schema,
        sideEffectClass: spec.sideEffectClass,
      });
    },
    // Lane 02 Account Security family. One exact-Home binding (serverId +
    // endpoint + signed Account credential) serves all intents; the Home
    // transaction remains the authority for every governance decision.
    accountSecurityGetAction: async ({ context: actionContext, signal }) => {
      const targetMismatch = await accountServerTargetMismatch(actionContext);
      if (targetMismatch) return targetMismatch;
      const requestHeaders = resolveRequestHeaders({
        context: actionContext,
        effectActionId: 'account.security.get',
        method: 'GET',
        path: ACCOUNT_SECURITY_PATH_V1,
      });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      return await executeAccountSecurityGet({
        headers: requestHeaders.headers,
        serverHttpBaseUrl,
        path: ACCOUNT_SECURITY_PATH_V1,
        outputSchema: AccountSecurityGetResponseV1Schema,
        ...(signal ? { signal } : {}),
      });
    },
    accountPasswordEnrollAction: async ({ input: actionInput, context: actionContext, signal }) => {
      const targetMismatch = await accountServerTargetMismatch(actionContext);
      if (targetMismatch) return targetMismatch;
      const body = AccountPasswordEnrollRequestV1Schema.parse(actionInput);
      const requestHeaders = resolveRequestHeaders({ context: actionContext, effectActionId: 'account.password.enroll', method: 'POST', path: ACCOUNT_PASSWORD_ENROLL_PATH_V1, body });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      return await executeAccountSecurityAction({
        headers: requestHeaders.headers,
        serverHttpBaseUrl,
        path: ACCOUNT_PASSWORD_ENROLL_PATH_V1,
        input: body,
        inputSchema: AccountPasswordEnrollRequestV1Schema,
        outputSchema: AccountPasswordMutationResponseV1Schema,
        ...(signal ? { signal } : {}),
      });
    },
    accountPasswordChangeAction: async ({ input: actionInput, context: actionContext, signal }) => {
      const targetMismatch = await accountServerTargetMismatch(actionContext);
      if (targetMismatch) return targetMismatch;
      const body = AccountPasswordChangeRequestV1Schema.parse(actionInput);
      const requestHeaders = resolveRequestHeaders({ context: actionContext, effectActionId: 'account.password.change', method: 'POST', path: ACCOUNT_PASSWORD_CHANGE_PATH_V1, body });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      return await executeAccountSecurityAction({
        headers: requestHeaders.headers,
        serverHttpBaseUrl,
        path: ACCOUNT_PASSWORD_CHANGE_PATH_V1,
        input: body,
        inputSchema: AccountPasswordChangeRequestV1Schema,
        outputSchema: AccountPasswordMutationResponseV1Schema,
        ...(signal ? { signal } : {}),
      });
    },
    accountPasswordRemoveAction: async ({ input: actionInput, context: actionContext, signal }) => {
      const targetMismatch = await accountServerTargetMismatch(actionContext);
      if (targetMismatch) return targetMismatch;
      const body = AccountPasswordRemoveRequestV1Schema.parse(actionInput);
      const requestHeaders = resolveRequestHeaders({ context: actionContext, effectActionId: 'account.password.remove', method: 'POST', path: ACCOUNT_PASSWORD_REMOVE_PATH_V1, body });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      return await executeAccountSecurityAction({
        headers: requestHeaders.headers,
        serverHttpBaseUrl,
        path: ACCOUNT_PASSWORD_REMOVE_PATH_V1,
        input: body,
        inputSchema: AccountPasswordRemoveRequestV1Schema,
        outputSchema: AccountPasswordMutationResponseV1Schema,
        ...(signal ? { signal } : {}),
      });
    },
    accountEmailChangeRequestAction: async ({ input: actionInput, context: actionContext, signal }) => {
      const targetMismatch = await accountServerTargetMismatch(actionContext);
      if (targetMismatch) return targetMismatch;
      const body = AccountEmailChangeRequestV1Schema.parse(actionInput);
      const requestHeaders = resolveRequestHeaders({ context: actionContext, effectActionId: 'account.email.change.request', method: 'POST', path: ACCOUNT_EMAIL_CHANGE_REQUEST_PATH_V1, body });
      if (!requestHeaders.ok) return externalActionHeaderRefusalFailure(requestHeaders);
      return await executeAccountSecurityAction({
        headers: requestHeaders.headers,
        serverHttpBaseUrl,
        path: ACCOUNT_EMAIL_CHANGE_REQUEST_PATH_V1,
        input: body,
        inputSchema: AccountEmailChangeRequestV1Schema,
        outputSchema: AccountEmailChangeRequestResponseV1Schema,
        ...(signal ? { signal } : {}),
      });
    },
  };
  return {
    ...deps,
    publicProfileActions: bindPublicProfileActionPorts({
      homeDomainAction: deps.homeDomainAction!, usage: deps.usageActions, buildSnapshot: buildPublicProfileSnapshot,
      assertCurrent: async context => {
        context.signal?.throwIfAborted();
        const mismatch = await accountServerTargetMismatch(context);
        if (mismatch) throw Object.assign(new Error(mismatch.error), { code: mismatch.errorCode });
        if (input.isCredentialCurrent && !await input.isCredentialCurrent()) {
          throw Object.assign(new Error('credential_scope_retired'), { code: 'credential_scope_retired' });
        }
      },
      getRepository: async (selector, context) => {
        const { readScmHostingRepository } = await import('@/scm/hostingProviders/readRepository');
        return await readScmHostingRepository({ selector, signal: context.signal });
      },
    }),
  };
}
