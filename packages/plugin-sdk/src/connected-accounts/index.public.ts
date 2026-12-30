export {
    HAPPIER_PROFILE_IMPORT_FIELD,
    ANTHROPIC_API_KEY_ENV,
    ANTHROPIC_CONNECTED_ACCOUNT_SERVICE,
    ANTIGRAVITY_OAUTH_PROFILE,
    CLAUDE_CONNECTED_ACCOUNT_SERVICE,
    CLAUDE_OAUTH_AUTHORIZE_URL,
    CLAUDE_OAUTH_CALLBACK_URL,
    CLAUDE_OAUTH_CLIENT_ID,
    CLAUDE_OAUTH_TOKEN_URL,
    CLAUDE_SUBSCRIPTION_ACCESS_TOKEN_ENVIRONMENT_REQUEST_V1,
    CLAUDE_SUBSCRIPTION_MATERIALIZATION_CONTRACT_V1,
    CLAUDE_SUBSCRIPTION_SETUP_TOKEN_ENVIRONMENT_REQUEST_V1,
    GEMINI_API_KEY_ENV,
    GEMINI_CONNECTED_ACCOUNT_SERVICE,
    GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1,
    GITHUB_CONNECTED_ACCOUNT_SERVICE,
    GITLAB_CONNECTED_ACCOUNT_SERVICE,
    GROK_CONNECTED_ACCOUNT_SERVICE,
    KIMI_CODE_ANTHROPIC_BASE_ENV,
    KIMI_CODE_API_BASE_ENV,
    KIMI_CODE_API_KEY_ENV,
    KIMI_CONNECTED_ACCOUNT_SERVICE,
    KIMI_SELECTED_CODE_API_KEY_ENV,
    META_API_KEY_ENV_KEY,
    MUSE_ACCOUNT_SERVICE,
    MUSE_CODE_CREDENTIAL_ENV_KEY,
    OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE,
    OPENAI_CODEX_OAUTH_PROFILE,
    OPENAI_CONNECTED_ACCOUNT_SERVICE,
    OPENAI_SELECTED_API_KEY_ENV,
    XAI_SELECTED_API_KEY_ENV,
} from './serviceDeclarations.js';
export {
    normalizeClaudeOauthProfileEntitlement,
    readClaudeOauthCredentialOrganizationId,
    readClaudeOauthProfileSubscriptionStatus,
} from './serviceDeclarations.js';
export { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES, findConflictingConnectedAccountAlternative } from '../connectedAccounts.js';
export type { AuthCallbackCreateInput, ClaudeOauthCredentialMetadata } from '../connectedAccounts.js';
export { requestDeviceGrantStep, type DeviceGrantStepInput } from './deviceGrantStep.js';
export { createManualTokenConnectedAccount } from './manualTokenAccount.js';
export {
    buildOAuthAuthorizationCodeForm,
    buildOAuthAuthorizationCodeUrl,
    publicOAuthClientUnavailable,
    requestOAuthEndpoint,
} from './oauthAuthorizationCode.js';
export {
    CONNECTED_ACCOUNT_SCOPE_SWITCH_REQUIRES_RECONNECT,
    classifyConnectedAccountTokenEndpointFailure,
    parseConnectedAccountTokenEndpointFailure,
} from './projections.js';
export {
    PROVIDER_LIMIT_EVIDENCE_CLASSIFIER_PROJECTION_V1,
    classifyProviderLimitEvidence,
} from '../cloud/providerLimitEvidence.js';
export type {
    ProviderLimitCategory,
    ProviderLimitEvidenceClassification,
    ProviderLimitEvidenceConfidence,
    ProviderLimitEvidenceProvenance,
} from '../cloud/providerLimitEvidence.js';
export type { AuthCallbackMode } from '../connectedAccounts.js';
export type { AuthCallbackWaitInput } from '../connectedAccounts.js';
export type { AuthFailureCode } from '../connectedAccounts.js';
export type { AuthLoopbackInput } from '../connectedAccounts.js';
export type { AuthMaterializationBinding } from '../connectedAccounts.js';
export type { AuthMaterializationHelpers } from '../connectedAccounts.js';
export type { AuthPkceChallenge } from '../connectedAccounts.js';
export type { AuthPromptTextInput } from '../connectedAccounts.js';
export type {
    AuthCallbackCreateResult,
    AuthCallbackResult,
    AuthCallbackService,
    AuthCallbackSession,
    AuthLoopbackResult,
    AuthOpenBrowserResult,
    AuthPromptTextResult,
    ConnectedAccountAuthDiagnostic,
    ConnectedAccountAuthFailure,
} from './projections.js';
export type { PluginConnectedAccountAuthCompletionResult as ConnectedAccountAuthCompletionResult } from '../services/connectedAccounts.js';
export type { PluginConnectedAccountFailureRetryEvidence as ConnectedAccountFailureRetryEvidence } from '../services/connectedAccounts.js';
export type { PluginConnectedAccountAuthenticationAttempt as ConnectedAccountAuthenticationAttempt } from '../services/connectedAccounts.js';
export type { ConnectedAccountAuthenticationContext } from '../connectedAccounts.js';
export type { ConnectedAccountPortableAuthenticationContext } from '../connectedAccounts.js';
export type { ConnectedAccountAuthenticationModeRuntime } from '../connectedAccounts.js';
export type { ConnectedAccountAuthenticationRuntime } from '../connectedAccounts.js';
export type { ConnectedAccountPortableReadContext, ConnectedAccountPortableRuntime } from '../connectedAccounts.js';
export type { PluginConnectedAccountBindingEvent as ConnectedAccountBindingEvent } from '../services/connectedAccounts.js';
export { connectedAccountUnavailable } from '../services/connectedAccounts.js';
export type { ConnectedAccountBindingSummary } from '../connectedAccounts.js';
export type { ConnectedAccountServiceKey } from '../connectedAccounts.js';
export type { ConnectedAccountCredentialStore } from '../connectedAccounts.js';
export type { PluginConnectedAccountDeviceBeginResult as ConnectedAccountDeviceBeginResult } from '../services/connectedAccounts.js';
export type { PluginConnectedAccountDevicePollResult as ConnectedAccountDevicePollResult } from '../services/connectedAccounts.js';
export type { ConnectedAccountHealthResult } from '../connectedAccounts.js';
export type { ConnectedAccountListRequest } from '../connectedAccounts.js';
export type { ConnectedAccountListedAccount } from '../connectedAccounts.js';
export type { ConnectedAccountListedMaterializationRequest } from '../connectedAccounts.js';
export type { ConnectedAccountListedState } from '../connectedAccounts.js';
export type { ConnectedAccountManualCompletion } from '../connectedAccounts.js';
export type { ConnectedAccountMaterialization } from '../connectedAccounts.js';
export type { ConnectedAccountMaterializationOptions } from '../connectedAccounts.js';
export type { ConnectedAccountMaterializationRequest } from '../connectedAccounts.js';
export type { ConnectedAccountMetadataList } from '../connectedAccounts.js';
export type { PluginConnectedAccountMutationContext as ConnectedAccountMutationContext } from '../services/connectedAccounts.js';
export type { PluginConnectedAccountOAuthBeginRequest as ConnectedAccountOAuthBeginRequest } from '../services/connectedAccounts.js';
export type { PluginConnectedAccountOAuthBeginResult as ConnectedAccountOAuthBeginResult } from '../services/connectedAccounts.js';
export type { PluginConnectedAccountOAuthCompletion as ConnectedAccountOAuthCompletion } from '../services/connectedAccounts.js';
export type { ConnectedAccountProviderIdentity } from '../services/connectedAccounts.js';
export type { ConnectedAccountPurposeDeclaration } from '../connectedAccounts.js';
export type { ConnectedAccountPurposeDeclarations } from './projections.js';
export type { AgentConnectedAccountPurposeTeamResourceDefault } from './projections.js';
export type { QualifiedConnectedAccountPurposeBindingTarget } from '../connectedAccounts.js';
export type { ConnectedAccountPurposeId } from '../connectedAccounts.js';
export type { PluginConnectedAccountReadContext as ConnectedAccountReadContext } from '../services/connectedAccounts.js';
export type { PluginConnectedAccountReconciliationResult as ConnectedAccountReconciliationResult } from '../services/connectedAccounts.js';
export type { ConnectedAccountRef } from '../connectedAccounts.js';
export type { ConnectedAccountRuntime } from '../connectedAccounts.js';
export type { ConnectedAccountRuntimeConfiguration } from '../connectedAccounts.js';
export type { PluginConnectedAccountRuntimeConfigurationTarget as ConnectedAccountRuntimeConfigurationTarget } from '../services/connectedAccounts.js';
export type { PluginConnectedAccountState as ConnectedAccountState } from '../services/connectedAccounts.js';
export type { ConnectedAccountsService } from '../connectedAccounts.js';
export type {
    ConnectedServiceCredentialRecordV1,
    ConnectedServiceId,
} from '../connectedAccounts.js';
export type { CredentialRequirementOptions } from '../connectedAccounts.js';
export {
    CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
    buildConnectedAccountRequestAuthClientSource,
} from './requestAuth.js';
export type { ConnectedAccountRequestAuthClientSourceParams } from './requestAuth.js';
export type { ConnectedAccountRequestAuthClient } from './requestAuth.js';
export type {
    ConnectedAccountAuthFailureRequestV1,
    ConnectedAccountQuotaFailureRequestV1,
    RequestAuthHeadersV1,
    RequestAuthFactsV1,
    RequestAuthHeaderMapV1,
    RequestAuthCredentialContextV1,
    QualifiedConnectedAccountPurposeV1,
    RequestAuthFailureOutcomeV1,
} from '../connectedAccounts.js';
export {
    HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON_ENV,
    HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON_ENV,
} from '../connectedAccounts.js';
export type { OauthAuthEntry } from '../connectedAccounts.js';
export type { OauthCredentialRecord } from '../connectedAccounts.js';
export type { OauthCredentialRecordWithExpiry } from '../connectedAccounts.js';
export type { PluginConnectedAccountAccessOnlyExportV1 } from '../connectedAccounts.js';
export type { PluginConnectedAccountAuthenticationModeV2 } from '../connectedAccounts.js';
export { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1, CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1 } from '../connectedAccounts.js';
export type { PluginConnectedAccountAuthenticationV2 } from '../connectedAccounts.js';
export type { PluginConnectedAccountConfigurationFieldV2 } from '../connectedAccounts.js';
export type { PluginConnectedAccountConfigurationV2 } from '../connectedAccounts.js';
export type { PluginConnectedAccountDescriptorContributionV2 } from '../connectedAccounts.js';
export type { PluginConnectedAccountMaterializationKind } from '../connectedAccounts.js';
export type { PluginConnectedAccountRegistrationApi } from '../services/connectedAccounts.js';
export type { ProviderAccountUsageQuotaScopeV1 } from '../connectedAccounts.js';
export type { ProviderAccountSubscriptionV1 } from '../connectedAccounts.js';
export type { ProviderAccountUsageSnapshotV1 } from '../connectedAccounts.js';
export type { ConnectedAccountCompletionObservation } from '../connectedAccounts.js';
export type {
    ConnectedServiceQuotaRecoveryCreditV1,
    ConnectedServiceQuotaRecoveryCreditsV1,
    ConnectedServiceQuotaRecoveryCreditDetailsV1,
    ConnectedServiceQuotaRecoveryCreditDetailsByIdV1,
} from '../connectedAccounts.js';
export type { QualifiedConnectedAccountRef } from '../connectedAccounts.js';
export type { ConnectedAccountActionFormSelectionV1 } from '../connectedAccounts.js';
export { ConnectedAccountActionFormOwnOrTeamSelectionV1Schema, ConnectedAccountActionFormSelectionV1Schema,
    connectedAccountActionFormSelectionV1JsonSchema, sameQualifiedConnectedAccountRef } from '../connectedAccounts.js';
export { QualifiedConnectedAccountRefJsonSchema } from '../connectedAccounts.js';
export { QualifiedConnectedAccountRefSchema } from '../connectedAccounts.js';
export type { QualifiedConnectedAccountServiceRef } from '../connectedAccounts.js';
export { QuotaFetchError } from '../connectedAccounts.js';
export { readConnectedAccountQuotaHttp } from '../connectedAccounts.js';
export {
    addSafeEpochMilliseconds,
    isLongProviderRateLimitWait,
    normalizeNonNegativeSafeMilliseconds,
    parseCompactDurationMs,
    parseProviderResetAt,
    parseProviderTimestampMs,
    parseRetryAfterHeader,
    parseRetryAfterValue,
} from '../connectedAccounts.js';
export type { ProviderResetTiming, ProviderResetTextEvidenceParser } from '../connectedAccounts.js';
export type { QuotaFetchErrorCode } from '../connectedAccounts.js';
export type { TokenCredentialRecord } from '../connectedAccounts.js';
export type { UnsupportedAccountUsage } from '../connectedAccounts.js';
export { buildOauthAuthEntry } from '../connectedAccounts.js';
export { defineAuthMaterialization } from '../connectedAccounts.js';
export { parseCredentialRecord } from '../connectedAccounts.js';
export { requireOauthCredentialRecordWithExpiry } from '../connectedAccounts.js';
export { requireTokenCredentialRecord } from '../connectedAccounts.js';
export { unsupportedAccountUsage } from '../connectedAccounts.js';
export { resolveConnectedServiceQuotaMeterLabel } from '../connectedAccounts.js';
export {
    isConnectedServiceQuotaCreditMeter,
    readConnectedServiceQuotaMeterExhaustion,
} from '../connectedAccounts.js';

export {
  computeConnectedAccountAccessTokenFingerprint,
  normalizeConnectedAccountAccessTokenFingerprint,
  type ConnectedAccountAccessTokenFingerprint,
} from './tokenFingerprint.js';

export { resolveConnectedAccountPlanLabel, resolveConnectedAccountUsageModelFamily } from '../connectedAccounts.js';
export { ConnectedServiceLimitCategoryV1Schema } from '../connectedAccounts.js';
export type { ConnectedAccountRequestAuthUseV1 } from '../connectedAccounts.js';
export { ConnectedServiceCredentialRevisionV1Schema } from '../connectedAccounts.js';
