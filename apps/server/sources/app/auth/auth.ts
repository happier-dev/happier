import { isOriginalAccountSessionSpawnCustodyV1, isOriginalExternalActionCustody, isOriginalSessionInputExternalActionCustody } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { ManagedTerminalEnrollmentScopeSchema, pendingManagedTerminalEnrollmentIsCurrentInTx,
    type ManagedTerminalEnrollmentScope } from "./managedTerminalEnrollment";
import { CREDENTIAL_LAST_USED_UPDATE_INTERVAL_MS, createAccountSignInInTx, ensureOtherComputerSignInInTx, hasVerifiedMachineBinding, readSignedAccountSignIn, retireSignInBoundStateInTx, revokeAccountSignInInTx, readLegacyPairingId, isLegacyPairingCurrent } from "./accountSignIns";
import { hasFullMachineCustody, type MachineDrivePolicy } from "@/app/machines/machineDriveReach";
import { isSignedCredentialAccountCurrent, isSignedCredentialRecordCurrent, type SignedCredentialAccountRecord } from "./signedCredentialCurrentness";
import { RefreshCredentialBootstrapRefusedError, issueRefreshCredentialInTx, type RefreshCredentialMintContext } from './refreshCredentials';
import { writeSessionEmbedRecipientEnvelopeInTx } from "@/app/session/encryption/sessionDataKeyEnvelopePersistence";
import type { AccountApiTokenChildCreateRequestV1 } from "@happier-dev/protocol/auth/accountApiTokens";
import * as privacyKit from "privacy-kit";
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { createServerAuthPurposeKeyReader, readLegacyServerMasterSecret, readServerKeyrings } from '@/modules/serverKeyring';
import { createHash, randomBytes } from "node:crypto";
import { readApprovalProfileBindingRefusalInTx, type ApprovalProfileBindingRefusal } from './apiTokenApprovalProfile';
import { markApiTokensChangedInTx, updatingApprovalProfileGrant, withdrawChildApiTokensInTx, writeApiTokenGrantsInTx } from './apiTokenProfileBindings';
import type { AccountApiTokensListActionInputV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { PredecessorMachineCredentialScopeV1Schema, type PredecessorMachineCredentialScopeV1 } from '@happier-dev/protocol/auth/refreshCredential';
import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from "@prisma/client";
import { AccountEncryptionMigrateExternalAuthBindingDigestV1Schema } from '@happier-dev/protocol/account/encryptionMigrate';
import { resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { OtherComputerSignInV1Schema, RestrictedMachineCredentialScopeV1Schema, type OtherComputerSignInV1, type RestrictedMachineCredentialScopeV1 } from '@happier-dev/protocol/auth/authToken';
import { AUTH_TOKEN_AUTHENTICATION_EVIDENCE_MAX_ITEMS, AuthTokenProvenanceSchema, AuthTokenProvenanceV2Schema, readAuthTokenProvenance, AuthTokenAuthenticationEvidenceSnapshotV1Schema, CommunityIndexPublisherCredentialClaimsV1Schema, type AuthTokenAuthority, type AuthTokenKind, type AuthTokenProvenanceAny, type AuthTokenAuthenticationEvidenceV1 } from '@happier-dev/protocol/auth/authToken';
import { PasswordCredentialMutationDigestV1Schema } from '@happier-dev/protocol/auth/passwordMutationChallenge';
import { accountApiTokenLabelBindingV1, type AccountApiTokenLabelSourceV1, parseAccountApiTokenBearerV1, AccountApiTokenCreateEncryptionV1Schema, AccountApiTokenEncryptionAccessSchema, type AccountApiTokenCreateEncryptionV1, type AccountApiTokenEncryptionAccess, type AccountApiTokenEncryptionAccessResponseV1, type ParsedAccountApiTokenBearerV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { projectPrivateLabelForRecipientV1, serializePrivateLabelStoredV1, type PrivateLabelReadV1, type PrivateLabelStoredV1 } from '@happier-dev/protocol';
import { isSameRemoteAssistantGrantV2, readRemoteAssistantProfileProofBaseV2 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import { applyApiTokenApprovalProfileUpdateV1, ApiTokenGrantV1Schema, StoredApiTokenGrantV1Schema, API_TOKEN_FULL_GRANT_V1, API_TOKEN_ENVIRONMENT_ACTION_IDS_V1, evaluateApiTokenGrantV1, hasApiTokenEncryptedContentConsentV1, isApiTokenGrantRestrictedV1, isApiTokenGrantTargetMemberV1, isApiTokenGrantWithinV1, readApiTokenGrantAvailabilityV1, readSessionPresetControllerV1, type ApiTokenGrantDenialReasonV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { projectDeploymentNativeAdmissionV1,
    isDeploymentDomainNativeAdmissionV1, isDeploymentDomainDnsNativeAdmissionV1, isDeploymentEnvironmentUpdateNativeAdmissionV1, isDeploymentBackupConfigureNativeAdmissionV1, isDeploymentTelemetryNativeAdmissionV1,
    createDeploymentCandidatePublicationV1, projectExternalActionDeploymentMetadataEnvironmentIdV1,
    projectExternalActionDeploymentMetadataReceiptIdV1, projectExternalActionDeploymentStopReceiptV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { isDeploymentDomainChildActionIdV1, isDeploymentChildRootActionIdV1, isDeploymentBackupActionIdV1 } from '@happier-dev/protocol';
import { TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { projectPresentSessionSpawnFirstInputCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { ACTION_INVOKE_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_HANDOFF_ACTION_ID_V1, SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isDeploymentBackupReadActionIdV1, isDeploymentApprovalMetadataPreparationActionIdV1, isDeploymentControllerSetActionIdV1,
    isDeploymentBackupEvidenceActionIdV1,
    DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1, DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1,
    isDeploymentReceiptObservationActionIdV1, deploymentOperationForRootActionV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { EmbedConfigV1Schema, StoredEmbedConfigV1Schema, type EmbedConfigV1 } from '@happier-dev/protocol/embed';
import { PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { type AccountStatusV1 } from '@happier-dev/protocol/home/governance';
import { ExternalActionExecutionAuthorizationBindingV1Schema, ExternalActionExecutionAuthorizationV1Schema,
    type ExternalActionExecutionAuthorizationBindingV1, type ExternalActionExecutionAuthorizationV1, type ExternalActionRequestEnvelope } from '@happier-dev/protocol/actions/externalActionApi';
import { AutomationRunNowSocialTargetSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { DESIGN_BUILD_SAVE_ACTION_REF_V1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildActionIdsV1';
import { projectExternalActionDesignBuildEnvelopeArtifactIdV1, projectExternalActionQuietReportHomeReadEnvelopeV1,
    projectExternalActionReviewCommentPublicationEnvelopeSelectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId, type QualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { selectDeploymentReviewedChildPlanV1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';
import {
    VerifiedEphemeralSessionRunnerPrincipalSchema,
    type VerifiedEphemeralSessionRunnerPrincipal,
} from "@happier-dev/protocol/ephemeralRunner/principal";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { db, getActivePrismaRuntime, getDbProviderFromEnv, isPrismaErrorCode } from "@/storage/db";
import { readSignedInArtifactLinkAdmission } from './externalActionArtifactSignedInLinkPurpose';
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { completeAccountContentRootUpgradeInTx } from "@/app/encryption/completeAccountContentRootUpgrade";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { deriveAccountEncryptionCurrentnessFromRow, readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { readAccountPqRecipientEnrollmentInTx } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { getOrCreateServerIdentityId, readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import type { TeamOperationAuthenticationContext } from "@/app/teams/actorContext";
import { assertAccountActive } from "./accountStatus";
import { admitExternalActionBrowserSessionInTx } from './externalActionBrowserAdmission';
import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';
import { afterTx, inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { eventRouter } from "@/app/events/eventRouter";
import { MACHINE_PRESET_PREPARE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { isMachinePresetFiniteOperationActionIdV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionIdsV1';
import { log, warn } from "@/utils/logging/log";
import { LRUTtlMap } from "@/utils/collections/lru";
import { createSha256SecretDigest, sha256SecretDigestMatches } from "./secretDigest";
import {
    isOAuthStateUnavailableError,
    OAuthStateUnavailableError,
} from "./oauthStateErrors";
import {
    parseAuthenticationEvidenceSnapshot,
    resolveCurrentAuthenticationEvidenceInTx,
} from "./authenticationEvidence";
import { verifyCurrentMaterializedRunnerPrincipal } from "@/app/ephemeralRunner/materializedRunnerPrincipalCurrentness";
import { resolveEffectiveCredentialAuthority } from "@happier-dev/protocol/actions/invocationAuthority";
import { hasCurrentSessionScopedMachineAccessInTx, hasCurrentSessionActionRpcSourceBinding } from "@/app/api/socket/sessionScopedBinding";
import { buildMachineAdmissionFactsSelect } from "@/app/machines/machineAccess";
import { decodeMachineStoredContent, withMachineContentSelect } from "@/storage/sessionMachineStoredContent";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { PROJECT_FINITE_ACTION_RPC_METHODS_V1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { computeActionInputApprovalDigestV1, DECISION_ACTION_IDS } from '@happier-dev/protocol/actions/decisionAuthority';
import { isApiTokenStatementCurrentV2, readUnverifiedEmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { EMBED_SESSION_BINDING_REQUIRED_ERROR, type AccountApiTokenApprovalProfileUpdateV1, type AccountApiTokenDeploymentInputV1, type AccountApiTokensReapplyProfileHttpInputV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import type { EmbedSessionRecipientStateV1 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingSchemasV1';
import { isApiTokenDeploymentVersionAnswerGrantV1, resolveApiTokenDeploymentGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { resolveManagedAcquireReviewV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { projectExternalActionSessionPluginChildV1, projectExternalActionProjectSessionDefaultsAdmissionV1, projectExternalActionProjectSourceCheckoutIdV1, projectExternalActionProjectSourceSetupReadV1, projectExternalActionReviewDocumentSubjectV1, projectExternalActionGitHubAppCloneSelectionV1, projectExternalActionInPlaceWorkspaceIdV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readExternalActionBindingAuthority, verifyExternalActionMachineRequestV1, type HandoffFiniteCarrierClaimV1Schema, type OwnedHandoffFiniteCarrierClaimV1Schema } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { RPC_METHODS as HANDOFF_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readRestrictedTargetForAccountCustody, resolveEffectiveMachineAccessClassInTx, resolveMachineAdmission } from '@/app/machines/machineAccess';
import { readWorkflowStartRunsV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { readReviewStartProjectSourceIdInTx } from '@/app/projects/reviewStartProjectSource';
import { bindExternalActionExecutionAuthorizationHttpPathV1, isRestrictedWorkflowStartBindingV1, readsOnlyNamedContentV1, isScopedDetachedRunBindingV1, isScopedReviewStartBindingV1, type ExternalActionHandoffWorkspaceTargetAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { prepareSessionHandoffFiniteCarrier } from '@/app/machines/peer/mediation/prepareSessionHandoffFiniteCarrier';
import { hasAdmittedExternalActionHandoffScope, projectExternalActionHandoffWorkspaceTargetAdmission, readAdmittedExternalActionHandoffMachineInTx, readAdmittedExternalActionHandoffPeerInTx } from './externalActionHandoffAdmission';
import { projectWorkspaceSyncAdmissionInputV1, type WorkspaceSyncAdmissionInputV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { readWorkspaceSyncAdmissionInTx } from './workspaceSyncAdmission';
import type { WorkflowExternalActionAdmission } from './externalActionExecutionAuthorization';
// After the Protocol barrels: this diagnostic module must not initialize Protocol schemas first.
import { withActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { core } from 'zod/mini';
import { admitAccountPrivateLabelWriteInTx, projectAccountPrivateLabelForRecipientV1, sealGeneratedAccountPrivateLabelInTx } from '@/app/encryption/accountPrivateLabelContent';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { readCurrentDeploymentAppTerminalCredentialInTx, type CurrentTerminalCredential } from '@/app/deployments/deploymentAppEnrollment';
import { withdrawHostedEscrowArmsInTx } from '@/app/automations/automationArmingGrant';

interface TokenGeneratorLike {
    new: (payload: Readonly<{
        user?: string;
        extras?: Readonly<Record<string, unknown>>;
        expiresInSeconds?: number;
    }>) => Promise<string>;
    publicKey: Uint8Array | number[];
}

interface TokenVerifierLike {
    verify: (token: string, options?: Readonly<{ allowExpired?: boolean }>) => Promise<any>;
}

// Persistent tokens have no expiry. Retain this read-only compatibility window until an
// explicit token epoch or forced re-auth retires tokens issued by privacy-kit 0.0.25 on Bun.
const LEGACY_BUN_SEED_CANDIDATE_COUNT = 64;

interface AuthTokens {
    generator: TokenGeneratorLike;
    verifier: TokenVerifierLike;
}

interface OAuthStateTokens {
    oauthStateVerifier: TokenVerifierLike;
    oauthStateGenerator: TokenGeneratorLike;
}

const OAUTH_STATE_TOKEN_SERVICE = "happier-oauth-state";
const readOAuthStateSigningKeys = createServerAuthPurposeKeyReader(OAUTH_STATE_TOKEN_SERVICE);
const EXTERNAL_ACTION_TOKEN_SERVICE = "happier-external-action-execution-authorization-v1";
const readExternalActionSigningKeys = createServerAuthPurposeKeyReader(EXTERNAL_ACTION_TOKEN_SERVICE);

function verifyWithRetainedTokenKeys(verifiers: readonly TokenVerifierLike[]): TokenVerifierLike {
    return {
        async verify(token, options) {
            for (const verifier of verifiers) {
                const verified = await verifier.verify(token, options);
                if (verified) return verified;
            }
            return null;
        },
    };
}

type OAuthStatePurpose = "account_encryption_first_key" | "account_password_enrollment" | "account_directory"
    | "team_admission" | "github_app_installation_verification" | "github_app_manifest_setup" | "supporter_github" | "supporter_discord";

type OAuthStatePayload = Readonly<{
    flow: "connect" | "auth";
    provider: string;
    sid?: string | null;
    userId?: string | null;
    publicKey?: string | null;
    proofHash?: string | null;
    purpose?: OAuthStatePurpose | null;
    requestDigest?: string | null;
    endpointUrl?: string | null;
    endpointServerIdentityId?: string | null;
    canonicalServerUrl?: string | null;
}>;

type DecodedAuthToken = Readonly<{
    userId: string;
    extras?: unknown;
    expiresAt?: number;
    tokenEpoch: number;
    provenance: AuthTokenProvenanceAny;
    restrictedMachine?: RestrictedMachineCredentialScopeV1;
    managedEnrollment?: ManagedTerminalEnrollmentScope;
    otherComputer?: OtherComputerSignInV1;
    signInId?: string;
    predecessorMachine?: PredecessorMachineCredentialScopeV1;
    legacySignIn: boolean;
    legacy: boolean;
}>;

export type { AuthTokenAuthority, AuthTokenKind, AuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';

/** Backward-compatible server spelling retained for existing request callers. */
export type AuthAuthority = AuthTokenAuthority;

/** An explicit, complete mint decision; no endpoint, extras, or token shape
 * may infer it. The canonical kind/authority mapping is owned by the protocol
 * provenance schema. */
export type CreateTokenOptions = Readonly<{
    signIn: "new"
        | { replaces: Readonly<{ signInId?: string; tokenEpoch?: number }> }
        | { none: "readiness" | "ephemeral_runner" }
        | { existing: string; record?: Readonly<{ id: string; accountId: string; kind: string }> | null };
    signInMethod?: string;
    kind: AuthTokenKind;
    authority: AuthTokenAuthority;
    authenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
}>;

/**
 * Server-verified PAT facts that may be projected only for the lifetime of
 * the request that authenticated the bearer. The plaintext PAT never leaves
 * the authorization header boundary.
 */
export type VerifiedApiTokenPrincipal = Readonly<{
    accountId: string;
    principalId: string;
    credentialId: string;
    authority: "account_automation";
    expiresAt: Date | null;
    grant: ApiTokenGrantV1;
    parentTokenId: string | null;
    embedConfig: EmbedConfigV1 | null;
    authenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
}>;

function isApiTokenChildMintRoot(token: Pick<VerifiedApiTokenPrincipal, "parentTokenId">): boolean {
    return token.parentTokenId === null;
}

export type ExternalActionExecutionAuthorizationMintInput =
    | Omit<Extract<ExternalActionExecutionAuthorizationBindingV1, { authentication: unknown }>, 'custodianAccountId' | 'installationId' | 'managedAccountExecutor' | 'deploymentObservationReceiptId' | 'contributedActionId' | 'designBuildArtifactId' | 'sessionPluginChild' | 'restrictedTarget' | 'sealsRequesterSignIn' | 'fullRequesterStart' | 'restrictedWorkflowStart' | 'startedByApiTokenId' | 'custodianDisplayName' | 'workflowRequesterConfirmation' | 'inPlaceWorkspaceId' | 'verifiedPresentSessionInput' | 'verifiedPresentSessionSpawnCreationTag' | 'workflowSessionStartAdmission'>
    | Omit<Extract<ExternalActionExecutionAuthorizationBindingV1, { credentialId: string }>, 'custodianAccountId' | 'installationId' | 'managedAccountExecutor' | 'deploymentObservationReceiptId' | 'contributedActionId' | 'designBuildArtifactId' | 'sessionPluginChild' | 'restrictedTarget' | 'sealsRequesterSignIn' | 'fullRequesterStart' | 'restrictedWorkflowStart' | 'startedByApiTokenId' | 'custodianDisplayName' | 'workflowRequesterConfirmation' | 'inPlaceWorkspaceId' | 'verifiedPresentSessionInput' | 'verifiedPresentSessionSpawnCreationTag' | 'workflowSessionStartAdmission'>;

type SignedCredentialCurrentness = Readonly<{
    signIn?: { id: string; label: string | null; lastSeenAt: Date | null; machineId: string | null; machineDriveReach?: MachineDrivePolicy };
    terminalCredential?: CurrentTerminalCredential & Readonly<{
        pendingManagedEnrollment?: ManagedTerminalEnrollmentScope;
    }>;
    predecessorMachine?: PredecessorMachineCredentialScopeV1;
    legacySignIn?: true;
}>;

type SignedCredentialIdentity = Readonly<{
    accountId: string;
    tokenEpoch: number | undefined;
    signInId?: string;
    terminal?: { extras: unknown };
    predecessorMachine?: PredecessorMachineCredentialScopeV1;
    legacySignIn?: boolean;
    expectedAccountMode?: 'plain' | 'e2ee';
}>;

/** An assistant's connection ends after this long without use. Each recorded use starts it again. */
export const API_TOKEN_OAUTH_CONNECTION_UNUSED_DAYS = 30;

export class AccountSignInMissingError extends Error {}

export type VerifiedAuthToken = Readonly<{
    signIn?: SignedCredentialCurrentness["signIn"];
    predecessorMachine?: SignedCredentialCurrentness["predecessorMachine"];
    restrictedMachine?: RestrictedMachineCredentialScopeV1;
    /** The Home made this sign-in for another person's computer, where this Account's work runs. */
    otherComputer?: OtherComputerSignInV1;
    legacySignIn?: true;
    userId: string;
    /** Current signed terminal selector; live sockets subscribe to its Machine owner's withdrawal. */
    terminalCredential?: SignedCredentialCurrentness["terminalCredential"];
    /** Verified signed credential revocation selector; PATs have their own row lifecycle. */
    tokenEpoch?: number;
    extras?: unknown;
    /** Canonical server-verified credential kind from the signed marker. */
    authTokenKind: AuthTokenKind;
    /** Effective authority after current Account terminal policy. */
    authority: AuthTokenAuthority;
    /** Signed provenance floor, kept separate from effective invocation authority. */
    authTokenMintedAuthority?: AuthTokenAuthority;
    /** Current credentials may carry bounded server-produced authentication facts. */
    authenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
    /** True only when the credential was accepted through the named
     * pre-marker ordinary-Home reader. Central admission consumes this fact
     * to deny a legacy credential on Directory-opt-in routes; a current
     * signed or database-minted credential is never legacy. */
    legacy: boolean;
    apiTokenPrincipal?: VerifiedApiTokenPrincipal;
    ephemeralSessionRunnerPrincipal?: VerifiedEphemeralSessionRunnerPrincipal;
}>;

export type AuthTokenVerificationDisposition =
    | Readonly<{ status: "verified"; credential: VerifiedAuthToken }>
    | Readonly<{ status: "invalid" }>
    | Readonly<{
        status: "rejected_restricted";
        authTokenKind: "ephemeral_session_runner";
    }>;

const REJECTED_EPHEMERAL_SESSION_RUNNER_CREDENTIAL = {
    status: "rejected_restricted",
    authTokenKind: "ephemeral_session_runner",
} as const;

type AuthTokenInternalVerification =
    | VerifiedAuthToken
    | typeof REJECTED_EPHEMERAL_SESSION_RUNNER_CREDENTIAL
    | null;

function isRejectedRestrictedCredential(
    value: AuthTokenInternalVerification,
): value is typeof REJECTED_EPHEMERAL_SESSION_RUNNER_CREDENTIAL {
    return value !== null
        && "status" in value
        && value.status === "rejected_restricted";
}

async function verifyCurrentEphemeralSessionRunnerPrincipal(
    accountId: string,
    extras: unknown,
): Promise<VerifiedEphemeralSessionRunnerPrincipal | null> {
    if (typeof extras !== "object" || extras === null || Array.isArray(extras)) return null;
    const parsed = VerifiedEphemeralSessionRunnerPrincipalSchema.safeParse(
        (extras as Readonly<Record<string, unknown>>).ephemeralSessionRunnerPrincipal,
    );
    if (!parsed.success || parsed.data.accountId !== accountId) return null;
    return await verifyCurrentMaterializedRunnerPrincipal(parsed.data);
}

export type CreatedApiToken = Readonly<{
    tokenId: string;
    /** Plaintext is returned only from this mint result and is never persisted. */
    token: string;
    label: PrivateLabelReadV1;
    labelSource?: AccountApiTokenLabelSourceV1;
    displayPrefix: string;
    createdAt: Date;
    expiresAt: Date | null;
    hasEncryptionAccess: boolean;
    hasUnattendedTeamAccess: boolean;
    grant: ApiTokenGrantV1;
    parentTokenId: string | null;
    activeChildCount: number;
    embedConfig: EmbedConfigV1 | null;
}>;

export type ApiTokenSummary = Readonly<{
    tokenId: string;
    label: PrivateLabelReadV1;
    labelSource?: AccountApiTokenLabelSourceV1;
    displayPrefix: string;
    createdAt: Date;
    lastUsedAt: Date | null;
    expiresAt: Date | null;
    hasEncryptionAccess: boolean;
    hasUnattendedTeamAccess: boolean;
    grant: ApiTokenGrantV1;
    parentTokenId: string | null;
    activeChildCount: number;
    embedConfig: EmbedConfigV1 | null;
    keyMissing?: true;
    embedSessionRecipient?: EmbedSessionRecipientStateV1;
}>;

/** Only PostgreSQL shares the Account lock between a child mint and an Artifact write. The other providers order them already. */
async function holdApiTokenRootInTx(tx: Tx, tokenId: string): Promise<void> {
    if (resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) !== "postgres") return;
    await tx.$queryRawUnsafe('SELECT "id" FROM "AccountApiToken" WHERE "id" = $1 FOR SHARE', tokenId);
}

function projectChildApiTokenAuthority(grant: ApiTokenGrantV1): ApiTokenGrantV1 {
    if (!grant.oauth) return grant;
    const { encryptedContent: _consent, encryptedContentProof: _proof, labelSource: _labelSource, ...oauth } = grant.oauth;
    return { ...grant, oauth };
}

export class ApiTokenOperationError extends Error {
    constructor(readonly code: ApprovalProfileBindingRefusal | typeof EMBED_SESSION_BINDING_REQUIRED_ERROR | "account-disabled" | "invalid_token" | "api_token_id_conflict" | "api_token_encryption_not_ready" | "api_token_encryption_stale" | "api_token_encryption_unavailable" | "api_token_label_invalid" | "api_token_label_mode_mismatch" | "api_token_label_recipient_envelope_rejected" | "credential_authentication_evidence_limit" | "credential_authentication_evidence_unavailable" | "team_authentication_required" | "api_token_child_forbidden" | "api_token_child_invalid" | "credential_scope_denied" | "source_access_denied" | "source_changed" | "deployment_content_unavailable" | "target_unavailable" | "invalid_envelope" | "present_user_required" | "workflow_requester_confirmation_required" | "approval_stale",
        readonly grantReason?: ApiTokenGrantDenialReasonV1,
        readonly details?: import('@happier-dev/protocol/actions/actionExecutionResult').ActionExecuteFailure['details'],
        readonly failureCause?: import('@happier-dev/protocol/actions/actionExecutionResult').ActionExecuteFailure['failureCause']) {
        super(code);
        this.name = "ApiTokenOperationError";
    }
}

type ExecutionAuthorizationMintRefusal = Readonly<{
    grantReason?: ApiTokenGrantDenialReasonV1;
    details?: ApiTokenOperationError['details'];
    failureCause?: ApiTokenOperationError['failureCause'];
    cause?: unknown;
}>;

/**
 * One refusing branch of the execution-authorization mint. The public code, details and envelope are
 * unchanged; the branch phase rides the hidden diagnostic and one server warn with closed facts only
 * (catalog Action id, code, grant reason, cause class/code, schema issue paths), never tokens or input values.
 */
function refuseExecutionAuthorizationMint(phase: string, actionId: string,
    code: ApiTokenOperationError['code'] = 'credential_scope_denied', refusal: ExecutionAuthorizationMintRefusal = {},
): ApiTokenOperationError {
    const error = new ApiTokenOperationError(code, refusal.grantReason, refusal.details, refusal.failureCause);
    const cause = refusal.cause;
    const causeCode = cause instanceof Error && 'code' in cause && typeof cause.code === 'string'
        ? cause.code : undefined;
    const issues = cause instanceof core.$ZodError
        ? cause.issues.map(issue => ({ path: issue.path.map(String).join('.'), code: issue.code })) : undefined;
    return withActionFailureDiagnostic(error, { phase, causeKind: 'access_denied' }, () => warn({
        module: 'external-action-execution-authorization-mint', phase, actionId, code,
        ...(refusal.grantReason ? { grantReason: refusal.grantReason } : {}),
        ...(cause instanceof Error ? { causeClass: cause.name } : {}), ...(causeCode ? { causeCode } : {}),
        ...(issues ? { issues } : {}),
    }, 'External Action execution authorization refused'));
}

function readApiTokenAccountContentBinding(
    account: Parameters<typeof deriveAccountEncryptionCurrentnessFromRow>[0],
): string | null {
    const result = deriveAccountEncryptionCurrentnessFromRow(account);
    if (result.status !== "ready" || result.currentness.encryptionMode !== "e2ee"
        || result.currentness.contentPublicKey === null) return null;
    return privacyKit.encodeBase64(result.currentness.contentPublicKey);
}

function matchesApiTokenClassicalEncryptionBinding(
    contentPublicKey: string | null,
    access: AccountApiTokenEncryptionAccess,
    serverIdentityId: string,
): boolean {
    return contentPublicKey === access.contentPublicKey && access.serverIdentityId === serverIdentityId;
}

async function matchesApiTokenEncryptionBinding(
    tx: Tx,
    accountId: string,
    account: Parameters<typeof deriveAccountEncryptionCurrentnessFromRow>[0],
    access: AccountApiTokenEncryptionAccess,
    serverIdentityId: string,
): Promise<boolean> {
    if (!matchesApiTokenClassicalEncryptionBinding(readApiTokenAccountContentBinding(account), access, serverIdentityId)) return false;
    if (access.v !== 2) return true;
    const enrolled = await readAccountPqRecipientEnrollmentInTx(tx, accountId);
    return enrolled?.binding.xWingDraft11Pk === access.accountXWingPublicKey;
}

/**
 * PAT-only verification seam for server-owned introspection consumers. It
 * intentionally cannot verify a signed session token.
 */
export type VerifyPatResult =
    | Readonly<{
        ok: true;
        accountId: string;
        principalId: string;
        credentialId: string;
        expiresAt: Date | null;
        authority: "account_automation";
        grant: ApiTokenGrantV1;
        parentTokenId: string | null;
        embedConfig: EmbedConfigV1 | null;
        authenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
    }>
    | Readonly<{
        ok: false;
        reason: "invalid_token";
    }>;

type VerifiedApiToken = Readonly<{
    accountId: string;
    credentialId: string;
    expiresAt: Date | null;
    grant: ApiTokenGrantV1;
    parentTokenId: string | null;
    embedConfig: EmbedConfigV1 | null;
    authenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
}>;

const MISSING_API_TOKEN_SECRET_DIGEST = "";

type CurrentApiTokenRow = Readonly<{
    id: string;
    secretDigest: string;
    accountId: string;
    expiresAt: Date | null;
    lastUsedAt: Date | null;
    authenticationEvidence: unknown;
    accessGrant: unknown;
    embedConfig: unknown;
    parentTokenId: string | null;
    parent: Readonly<{ accountId: string; parentTokenId: string | null; expiresAt: Date | null; embedConfig: unknown }> | null;
    Account: Readonly<{ status: AccountStatusV1 }>;
}>;

const API_TOKEN_CURRENT_FIELDS = {
    id: true, accountId: true, expiresAt: true, lastUsedAt: true, secretDigest: true,
    authenticationEvidence: true, accessGrant: true, embedConfig: true, parentTokenId: true,
    parent: { select: { accountId: true, parentTokenId: true, expiresAt: true, embedConfig: true } },
    Account: { select: { status: true } },
} as const;

function readCanonicalFullApiTokenGrantFast(value: unknown): ApiTokenGrantV1 | null {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (
        record.v !== 1
        || record.actions !== null
        || record.targets !== null
        || typeof record.approve !== "boolean"
        || !Array.isArray(record.origins)
        || record.origins.length !== 0
        || record.models !== null
        || record.permissionModes !== null
        || record.create !== null
        || record.deployApproval !== undefined
        || (record.automationIds !== undefined && record.automationIds !== null)
    ) {
        return null;
    }
    let keyCount = 0;
    let hasAutomationIds = false;
    for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        keyCount += 1;
        switch (key) {
            case "v":
            case "actions":
            case "targets":
            case "approve":
            case "origins":
            case "models":
            case "permissionModes":
            case "create":
                break;
            case "automationIds":
                hasAutomationIds = true;
                break;
            case "deployApproval":
                break;
            default:
                return null;
        }
    }
    const expectedKeys = 8 + (hasAutomationIds ? 1 : 0) + (Object.prototype.hasOwnProperty.call(record, "deployApproval") ? 1 : 0);
    if (keyCount !== expectedKeys) return null;
    return hasAutomationIds && record.automationIds === null
        ? {
            v: 1,
            actions: null,
            targets: null,
            approve: record.approve,
            origins: [],
            models: null,
            permissionModes: null,
            create: null,
            automationIds: null,
        }
        : {
            v: 1,
            actions: null,
            targets: null,
            approve: record.approve,
            origins: [],
            models: null,
            permissionModes: null,
            create: null,
        };
}

function readApiTokenGrant(value: unknown): ApiTokenGrantV1 {
    const fast = readCanonicalFullApiTokenGrantFast(value);
    if (fast !== null) return fast;
    const parsed = StoredApiTokenGrantV1Schema.safeParse(value);
    if (!parsed.success) throw new ApiTokenOperationError("invalid_token");
    return parsed.data;
}

function readApiTokenEmbedConfig(value: unknown): EmbedConfigV1 | null {
    return value == null ? null : StoredEmbedConfigV1Schema.parse(value);
}

function requireApiTokenLabelMode(account: Readonly<{ encryptionMode: unknown }>) {
    const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(account);
    if (mode.status !== "ready") throw new ApiTokenOperationError("api_token_encryption_unavailable");
    return mode.mode;
}

function requireAdmittedApiTokenLabel(
    admitted: Awaited<ReturnType<typeof admitAccountPrivateLabelWriteInTx>>,
): PrivateLabelStoredV1 {
    if (admitted.kind === "available") {
        return admitted.stored;
    }
    if (admitted.kind === "mode_mismatch") throw new ApiTokenOperationError("api_token_label_mode_mismatch");
    if (admitted.kind === "recipient_envelope_rejected") {
        throw new ApiTokenOperationError("api_token_label_recipient_envelope_rejected");
    }
    throw new ApiTokenOperationError("api_token_label_invalid");
}

function projectApiTokenLabelForAccount(params: Readonly<{
    serialized: string;
    mode: "plain" | "e2ee";
    accountId: string;
}>): PrivateLabelReadV1 {
    const projected = projectAccountPrivateLabelForRecipientV1({
        serialized: params.serialized,
        mode: params.mode,
        recipientAccountId: params.accountId,
    });
    if (projected.kind === "available") return projected.label;
    if (projected.kind === "mode_mismatch") throw new ApiTokenOperationError("api_token_label_mode_mismatch");
    throw new ApiTokenOperationError("api_token_label_invalid");
}

function selectApiTokenSummary(now: Date) {
    return {
        id: true,
        label: true,
        createdAt: true,
        lastUsedAt: true,
        expiresAt: true,
        secretDigest: true,
        encryptionAccess: true,
        authenticationEvidence: true,
        accessGrant: true,
        embedConfig: true,
        parentTokenId: true,
        _count: { select: { children: { where: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } } } },
    } satisfies Prisma.AccountApiTokenSelect;
}

/** The only token formats that may carry encryption access for this grant. */
function admitsApiTokenEncryptionAccess(
    access: AccountApiTokenEncryptionAccess,
    grant: ApiTokenGrantV1,
    embedConfig: EmbedConfigV1 | null,
): boolean {
    const ownRecipient = access.v === 3;
    return grant.oauth === undefined && isApiTokenGrantRestrictedV1(grant) === ownRecipient && (embedConfig === null || ownRecipient);
}

/**
 * An Embed or limited token carries the owner's readable statement, which its computer compares with the rules Home
 * applies. An older Embed carries a sealed proof of its targets. Home can't check either, but it refuses a statement
 * that no computer would accept for this row.
 */
function matchesApiTokenRecipientBinding(binding: string | undefined, row: Readonly<{
    serverIdentityId: string; accountId: string; tokenId: string; recipientPublicKey: string;
    grant: ApiTokenGrantV1; expiresAt: Date | null; embedConfig: EmbedConfigV1 | null;
}>): boolean {
    if (binding === undefined) return false;
    const stated = readUnverifiedEmbedSessionRecipientBindingV2(binding);
    if (stated === null) return row.embedConfig !== null;
    return stated.homeId === row.serverIdentityId && stated.accountId === row.accountId
        && stated.tokenId === row.tokenId && stated.recipientPublicKey === row.recipientPublicKey
        && (stated.expiresAt === null ? null : Date.parse(stated.expiresAt)) === (row.expiresAt?.getTime() ?? null)
        && isApiTokenStatementCurrentV2({ ...row, embedSessionRecipient: { binding } });
}

/** The own key of an Embed or limited token for current Sessions, and its owner's proof. */
function projectEmbedSessionRecipient(access: AccountApiTokenEncryptionAccess | null | undefined): EmbedSessionRecipientStateV1 | null {
    if (access?.v !== 3) return null;
    const { embedSessionRecipientPublicKey: publicKey, embedSessionRecipientBinding: binding } = access;
    return { publicKey, ...(binding ? { binding } : {}) };
}

function projectApiTokenSummary(
    row: Prisma.AccountApiTokenGetPayload<{ select: ReturnType<typeof selectApiTokenSummary> }>,
    accountId: string,
    mode: "plain" | "e2ee",
): ApiTokenSummary {
    const grant = readApiTokenGrant(row.accessGrant);
    const labelSource = grant.oauth?.labelSource;
    const embedConfig = readApiTokenEmbedConfig(row.embedConfig);
    const access = AccountApiTokenEncryptionAccessSchema.safeParse(row.encryptionAccess);
    const encryptionAccess = access.success && admitsApiTokenEncryptionAccess(access.data, grant, embedConfig) ? access.data : null;
    const embedSessionRecipient = projectEmbedSessionRecipient(encryptionAccess);
    return {
        tokenId: row.id,
        ...(labelSource === undefined ? {} : { labelSource }),
        label: projectApiTokenLabelForAccount({ serialized: row.label, mode, accountId }),
        displayPrefix: createApiTokenDisplayPrefix(row.id),
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
        expiresAt: row.expiresAt,
        hasEncryptionAccess: encryptionAccess !== null,
        hasUnattendedTeamAccess: parseAuthenticationEvidenceSnapshot(row.authenticationEvidence) !== null,
        grant,
        parentTokenId: row.parentTokenId,
        activeChildCount: row._count.children,
        embedConfig,
        ...(embedConfig && row.secretDigest === MISSING_API_TOKEN_SECRET_DIGEST ? { keyMissing: true as const } : {}),
        ...(embedSessionRecipient ? { embedSessionRecipient } : {}),
    };
}

type CreateApiTokenParams = Readonly<{
    accountId: string; tokenId: string; expiresAt?: Date | null;
    signedCredential?: Pick<SignedCredentialIdentity, 'tokenEpoch' | 'signInId' | 'legacySignIn'> & Readonly<{
        /** Home verified an ordinary, direct terminal sign-in for token creation. */
        directMachineSignIn?: true;
    }>;
    encryption?: AccountApiTokenCreateEncryptionV1;
    authenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
    grant?: ApiTokenGrantV1; embedConfig?: EmbedConfigV1;
    deploymentAuthentication?: TeamOperationAuthenticationContext;
    /** The person's Connect approval; the only way a new credential gains the consent. */
    oauthEncryptedContent?: 'via_home';
    /** The person's proof of the connection's rules. */
    oauthEncryptedContentProof?: string;
    parentTokenId?: string;
    deployment?: AccountApiTokenDeploymentInputV1;
}> & (
    | Readonly<{ label: PrivateLabelStoredV1; oauthDefaultLabel?: never }>
    | Readonly<{ label?: never; oauthDefaultLabel: string }>
);

type ApiTokenEmbedParentRecipient = Readonly<{ grant: ApiTokenGrantV1; binding: string;
    /** Null for a token made by a limited token: its address stands in what its maker signed, which its owner's computer checks. */
    recipientPublicKey: string | null;
    /** A limited token, not an Embed: it holds only the Sessions it started or that its owner named. */
    limitedToken: boolean }>;
/** An Embed or limited token its owner made: its own address is always stored. */
type ApiTokenEmbedRootRecipient = ApiTokenEmbedParentRecipient & Readonly<{ recipientPublicKey: string }>;

export type ApiTokenRevocation = Readonly<{ revoked: boolean; revokedTokenIds: readonly string[] }>;
export type ApiTokenRevokeAllResult = Readonly<{ revokedCount: number; revokedTokenIds: readonly string[] }>;
export type AdmittedHttpSessionSource = NonNullable<ExternalActionExecutionAuthorizationBindingV1['sessionActionSource']>
    & Readonly<{ accountId: string; sourceSessionId: string; requestId: string }>;

export type ExternalActionGrantEvaluationContext = Readonly<{ input?: unknown;
    requestEnvelope?: ExternalActionRequestEnvelope;
    workflowRequesterConfirmation?: ExternalActionExecutionAuthorizationBindingV1['workflowRequesterConfirmation'];
    /** Home-derived contributed Action identity projected from an `action.invoke` envelope. */
    contributedAction?: PluginContributionIdentityV1;
    /** Internal placement decision; no public request/binding field is trusted. */
    managedCreationRecovery?: true;
    managedMachineAdmission?: import('@happier-dev/protocol/machines/machineAccessV1').SocketRpcMachineAdmissionContextV1
        & import('./externalActionExecutionAuthorization').ExternalActionExecutionMachineAdmissionFacts;
    /** The exact installed carrier and requester mode selected by the Home route. */
    httpMintSelection?: Readonly<{ actorAccountId: string; machineId: string; custodianAccountId: string;
        installationId: string; accountMode?: 'plain' | 'e2ee'; startingSignInId?: string; fullRequesterStart?: true; restrictedWorkflowStart?: true;
        /** What the start of this step's Run named. */
        pressedWorkflowStep?: Pick<ExternalActionExecutionAuthorizationBindingV1, 'workflowStartRuns'>;
        admittedSource?: AdmittedHttpSessionSource;
        restrictedSpawnPublisherSignInId?: string;
        workflowSessionStartAdmission?: ExternalActionExecutionAuthorizationBindingV1['workflowSessionStartAdmission'];
        accessClass?: import('@happier-dev/protocol/machines/machineAccessV1').MachineAccessClassV1;
        effectiveAccessClass?: import('@happier-dev/protocol/machines/machineAccessV1').MachineAccessClassV1 | null }>;
    browserSessionId?: string;
    usageCollectorParent?: ExternalActionExecutionAuthorizationBindingV1;
    /** Fresh Account credential authority verified by the HTTP ingress. */
    verifiedPresentAccountCredential?: true;
    callerAuthority?: import('@happier-dev/protocol/actions/externalActionBindingAuthority').ExternalActionBindingAuthorityV1;
    workflowAdmission?: WorkflowExternalActionAdmission;
    managedCreationAdmission?: import('./externalActionManagedAdmission').ManagedCreationChildAdmission;
    deploymentLinkEnvironmentId?: string;
    deploymentLinkReplacement?: import('@happier-dev/protocol/actions/externalActionApi').DeploymentLinkReplacementV1;
    workspaceSyncAdmission?: WorkspaceSyncAdmissionInputV1;
    deploymentNativeAdmission?: ReturnType<typeof projectDeploymentNativeAdmissionV1>;
    deploymentReview?: import('@happier-dev/protocol/actions/externalActionApi').ExternalActionExecutionAuthorizationRequestV1['deploymentReview'];
    sessionSpawnInputKind?: 'public_api' | 'canonical_admission';
    apiTokenStartChoices?: import('@/app/api/socket/apiTokenGuestStart').ApiTokenStartChoices;
    resolveCurrentSessionMachine?: (input: Readonly<{ accountId: string; sessionId: string }>) => Promise<string | null>;
}>;

/** The API adapter maps this canonical creation rejection to `invalid_request`. */
export class InvalidApiTokenExpiryError extends Error {
    constructor() {
        super("API token expiry must be in the future");
    }
}

const API_TOKEN_SECRET_BYTES = 32;
const API_TOKEN_DISPLAY_ID_LENGTH = 8;
// API-token verification may be high frequency. Five minutes bounds each valid
// token to one durable activity write per interval while retaining useful UI
// observability; revocation is still a row deletion checked on every request.

export function isApiTokenCandidate(token: string): boolean {
    return token.startsWith("hap_");
}

function createApiTokenSecretDigest(secret: string): Buffer {
    return createSha256SecretDigest(secret);
}

function apiTokenSecretDigestMatches(storedDigest: string, suppliedSecret: string): boolean {
    return sha256SecretDigestMatches(storedDigest, suppliedSecret);
}

function createApiTokenDisplayPrefix(tokenId: string): string {
    return `hap_v1_${tokenId.slice(0, API_TOKEN_DISPLAY_ID_LENGTH)}`;
}

function createApiTokenBearer(tokenId: string, secret: string): string {
    return `hap_v1_${tokenId}_${secret}`;
}

class AuthModule {
    private tokenCache: LRUTtlMap<string, DecodedAuthToken> | null = null;
    private tokens: AuthTokens | null = null;
    private externalActionExecutionAuthorizationTokens: AuthTokens | null = null;
    private oauthStateTokens: OAuthStateTokens | null = null;
    private oauthStateTokensInitPromise: Promise<OAuthStateTokens> | null = null;

    private resolveAuthTokenCacheTtlMsFromEnv(env: NodeJS.ProcessEnv): number {
        const raw = (env.AUTH_TOKEN_CACHE_TTL_SECONDS ?? "").toString().trim();
        const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
        const seconds = Number.isFinite(parsed) && parsed > 0 ? parsed : 600;
        const clampedSeconds = Math.max(1, Math.min(86_400, seconds));
        return clampedSeconds * 1000;
    }

    private resolveAuthTokenCacheMaxEntriesFromEnv(env: NodeJS.ProcessEnv): number {
        const raw = (env.AUTH_TOKEN_CACHE_MAX_ENTRIES ?? "").toString().trim();
        const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
        const maxEntries = Number.isFinite(parsed) && parsed >= 0 ? parsed : 4096;
        return Math.max(0, Math.min(200_000, maxEntries));
    }
    
    private resolveOauthStateTtlMsFromEnv(env: NodeJS.ProcessEnv): number {
        const raw = (env.OAUTH_STATE_TTL_SECONDS ?? "").toString().trim();
        const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
        const seconds = Number.isFinite(parsed) && parsed > 0 ? parsed : 600;
        const clampedSeconds = Math.max(60, Math.min(3600, seconds));
        return clampedSeconds * 1000;
    }

    private requireMasterSecret(env: NodeJS.ProcessEnv): string {
        const masterSecret = readLegacyServerMasterSecret(env);
        if (!masterSecret) {
            throw new Error("HANDY_MASTER_SECRET is required");
        }
        return masterSecret;
    }

    private deriveLegacyBunSeedCandidate(masterSecret: string, attempt: number): string {
        if (attempt === 0) {
            return masterSecret;
        }
        return createHash("sha256")
            .update(`happier-auth-seed-v1:${attempt}:${masterSecret}`)
            .digest("base64url");
    }

    private async createPersistentAuthTokens(masterSecret: string): Promise<AuthTokens> {
        const { signing: signingKeys, acceptLegacyAccountTokens } = readServerKeyrings(process.env, masterSecret);
        const generator = await privacyKit.createPersistentTokenGenerator({
            service: "handy",
            seed: signingKeys?.active.secret ?? masterSecret,
            ...(signingKeys ? { keyId: signingKeys.active.id } : {}),
        });
        const primaryVerifier = await privacyKit.createPersistentTokenVerifier({
            service: "handy",
            publicKey: Uint8Array.from(generator.publicKey),
        });
        const previousVerifiers = new Map(await Promise.all((signingKeys?.previous ?? []).map(async key => {
            const previousGenerator = await privacyKit.createPersistentTokenGenerator({ service: 'handy', seed: key.secret });
            return [key.id, await privacyKit.createPersistentTokenVerifier({
                service: 'handy', publicKey: Uint8Array.from(previousGenerator.publicKey),
            })] as const;
        })));
        let legacyPrimaryVerifier: TokenVerifierLike | null = null;
        if (acceptLegacyAccountTokens) {
            legacyPrimaryVerifier = primaryVerifier;
            if (signingKeys) {
                const legacyGenerator = await privacyKit.createPersistentTokenGenerator({ service: 'handy', seed: masterSecret });
                legacyPrimaryVerifier = await privacyKit.createPersistentTokenVerifier({
                    service: 'handy', publicKey: Uint8Array.from(legacyGenerator.publicKey),
                });
            }
        }

        let legacyVerifierPromise: Promise<TokenVerifierLike | null> | null = null;
        const getLegacyVerifier = (): Promise<TokenVerifierLike | null> => {
            // Resolve historical keys only after a primary miss; concurrent requests
            // share the same derivation work for this auth owner's lifetime.
            legacyVerifierPromise ??= (async () => {
                const legacySeedCandidates = Array.from(
                    { length: LEGACY_BUN_SEED_CANDIDATE_COUNT },
                    (_, attempt) => this.deriveLegacyBunSeedCandidate(masterSecret, attempt),
                );
                const legacyKey =
                    await privacyKit.resolveLegacyBunStandardBase64PersistentTokenPublicKey({
                        service: "handy",
                        seedCandidates: legacySeedCandidates,
                    });

                if (!legacyKey || legacyKey.candidateIndex === 0) {
                    return null;
                }

                const legacyVerifier = await privacyKit.createPersistentTokenVerifier({
                    service: "handy",
                    publicKey: legacyKey.publicKey,
                });
                log(
                    { module: "auth", level: "warn" },
                    `Historical Bun auth-token verification enabled (attempt=${legacyKey.candidateIndex})`,
                );

                return legacyVerifier;
            })();
            return legacyVerifierPromise;
        };

        return {
            generator,
            verifier: {
                verify: async (token: string, options?: Readonly<{ allowExpired?: boolean }>) => {
                    let keyId: string | undefined;
                    try {
                        keyId = decodeProtectedHeader(token).kid;
                    } catch {
                        return null;
                    }
                    if (keyId !== undefined) {
                        if (!signingKeys) return null;
                        const verifier = keyId === signingKeys.active.id ? primaryVerifier : previousVerifiers.get(keyId);
                        return verifier ? verifier.verify(token, options) : null;
                    }
                    if (!legacyPrimaryVerifier) return null;
                    const verified = await legacyPrimaryVerifier.verify(token, options);
                    if (verified !== null) return verified;
                    const legacyVerifier = await getLegacyVerifier();
                    return legacyVerifier ? legacyVerifier.verify(token, options) : null;
                },
            },
        };
    }

    private async createPersistentExternalActionExecutionAuthorizationTokens(
        masterSecret: string,
    ): Promise<AuthTokens> {
        const keys = readExternalActionSigningKeys();
        const createGenerator = (seed: string) => privacyKit.createPersistentTokenGenerator({
            service: EXTERNAL_ACTION_TOKEN_SERVICE, seed,
        });
        const generator = await createGenerator(keys?.active.toString('base64url') ?? masterSecret);
        const createVerifier = (signer: TokenGeneratorLike) => privacyKit.createPersistentTokenVerifier({
            service: EXTERNAL_ACTION_TOKEN_SERVICE,
            publicKey: Uint8Array.from(signer.publicKey),
        });
        const retainedSeeds = keys ? [...keys.previous.map(key => key.toString('base64url')), masterSecret] : [];
        const verifiers = await Promise.all([
            createVerifier(generator),
            ...retainedSeeds.map(async seed => await createVerifier(await createGenerator(seed))),
        ]);
        return { generator, verifier: verifyWithRetainedTokenKeys(verifiers) };
    }

    private async getOauthStateTokens(): Promise<OAuthStateTokens> {
        if (this.oauthStateTokens) {
            return this.oauthStateTokens;
        }
        if (this.oauthStateTokensInitPromise) {
            return await this.oauthStateTokensInitPromise;
        }
        const masterSecret = this.requireMasterSecret(process.env);
        const oauthStateTtlMs = this.resolveOauthStateTtlMsFromEnv(process.env);
        this.oauthStateTokensInitPromise = (async () => {
            try {
                const keys = readOAuthStateSigningKeys();
                const activeSeed = keys?.active.toString('base64url') ?? masterSecret;
                const retainedSeeds = keys ? [...keys.previous.map(key => key.toString('base64url')), masterSecret] : [];
                const createGenerator = (seed: string) => privacyKit.createEphemeralTokenGenerator({
                    service: OAUTH_STATE_TOKEN_SERVICE,
                    seed,
                    ttl: oauthStateTtlMs,
                });
                const oauthStateGenerator = await createGenerator(activeSeed);
                const createVerifier = (generator: TokenGeneratorLike) => privacyKit.createEphemeralTokenVerifier({
                    service: OAUTH_STATE_TOKEN_SERVICE,
                    publicKey: Uint8Array.from(generator.publicKey),
                });
                const verifiers = await Promise.all([
                    createVerifier(oauthStateGenerator),
                    ...retainedSeeds.map(async seed => await createVerifier(await createGenerator(seed))),
                ]);
                const oauthStateVerifier = verifyWithRetainedTokenKeys(verifiers);
                return { oauthStateGenerator, oauthStateVerifier };
            } catch (error) {
                const errorName =
                    error && typeof error === "object" && "name" in error
                        ? String(error.name)
                        : "unknown";
                log(
                    { module: "auth", level: "warn" },
                    `OAuth state backend unavailable (ephemeral token init failed; error=${errorName})`
                );
                throw new OAuthStateUnavailableError();
            }
        })();

        try {
            this.oauthStateTokens = await this.oauthStateTokensInitPromise;
            return this.oauthStateTokens;
        } finally {
            this.oauthStateTokensInitPromise = null;
        }
    }

    async init(): Promise<void> {
        if (this.tokens) {
            return; // Already initialized
        }
        
        log({ module: 'auth' }, 'Initializing auth module...');
        
        const masterSecret = this.requireMasterSecret(process.env);

        const [tokens, externalActionExecutionAuthorizationTokens] = await Promise.all([
            this.createPersistentAuthTokens(masterSecret),
            this.createPersistentExternalActionExecutionAuthorizationTokens(masterSecret),
        ]);
        this.tokens = tokens;
        this.externalActionExecutionAuthorizationTokens = externalActionExecutionAuthorizationTokens;

        const tokenCacheMaxEntries = this.resolveAuthTokenCacheMaxEntriesFromEnv(process.env);
        if (tokenCacheMaxEntries > 0) {
            const tokenCacheTtlMs = this.resolveAuthTokenCacheTtlMsFromEnv(process.env);
            this.tokenCache = new LRUTtlMap({
                maxSize: tokenCacheMaxEntries,
                ttlMs: tokenCacheTtlMs,
            });
        } else {
            this.tokenCache = null;
        }
        
        log({ module: 'auth' }, 'Auth module initialized');
    }
    
    async createToken(
        userId: string,
        extras: unknown | undefined,
        options: CreateTokenOptions,
    ): Promise<string> {
        return await inTx(tx => this.createTokenInTx(tx, userId, extras, options));
    }

    async mintExternalActionExecutionAuthorization(
        input: ExternalActionExecutionAuthorizationMintInput,
        context: ExternalActionGrantEvaluationContext = {},
    ): Promise<ExternalActionExecutionAuthorizationV1> {
        const refuse = (phase: string, code?: ApiTokenOperationError['code'], refusal?: ExecutionAuthorizationMintRefusal) =>
            refuseExecutionAuthorizationMint(`external_action.mint.${phase}`, input.actionId, code, refusal);
        if (!this.externalActionExecutionAuthorizationTokens) {
            throw new Error("Auth module not initialized");
        }
        const signedInArtifactLink = readSignedInArtifactLinkAdmission(input.actionId, context.input);
        // Only this mint decides Full on both sides; a caller never supplies it.
        if (Object.hasOwn(input, 'sealsRequesterSignIn')) throw refuse('requester_sign_in', 'invalid_envelope');
        if (input.enrolledWorkflowRunStep?.pressed && !context.httpMintSelection?.pressedWorkflowStep) throw refuse('workflow_step');
        const admitted = context.managedMachineAdmission;
        const selection = context.httpMintSelection;
        if (selection && (!admitted || selection.actorAccountId !== input.accountId || selection.machineId !== input.machineId
            || selection.installationId !== admitted.installationId
            || selection.custodianAccountId !== admitted.custodianAccountId)) {
            throw refuse('machine_installation', 'target_unavailable');
        }
        const carrier = selection ?? (input.requesterOperationRead && admitted?.selectedInstallationPublicKey ? admitted : undefined);
        const accessClass = selection?.accessClass ?? admitted?.selectedInstallationAccessClass;
        const machine = carrier && accessClass ? { accountId: carrier.custodianAccountId, installationId: carrier.installationId, accessClass }
            : await db.machine.findUnique({ where: { id: input.machineId }, select: { accountId: true, installationId: true, accessClass: true } });
        if (carrier && (machine?.installationId !== carrier.installationId || machine?.accountId !== carrier.custodianAccountId)) {
            throw refuse('machine_installation', 'target_unavailable');
        }
        if (!machine?.installationId) throw refuse('machine_installation', 'target_unavailable');
        // Assigned continuations retain their separate credential lifecycle. Ordinary
        // signed mint validates the observed mode together with the late epoch check.
        const expectedAccountMode = 'authentication' in input && !context.workflowAdmission && !context.managedCreationAdmission
            ? selection?.accountMode : undefined;
        const accountEncryptionMode = expectedAccountMode
            ?? (await db.account.findUnique({ where: { id: input.accountId }, select: { encryptionMode: true } }))?.encryptionMode;
        if (accountEncryptionMode === undefined) throw refuse('account', 'invalid_token');
        const effectiveAccessClass = selection?.effectiveAccessClass !== undefined ? selection.effectiveAccessClass
            : await inReadSnapshot(tx => resolveEffectiveMachineAccessClassInTx(tx,
                { machineId: input.machineId, actorAccountId: input.accountId }));
        // A daemon that builds the Session creation Approval itself names the foreign custodian from this binding.
        const custodianDisplayName = input.actionId === 'session.spawn_new' && input.accountId !== machine.accountId
            ? resolveAccountDisplayLabelV1(await db.account.findUnique({ where: { id: machine.accountId }, select: { name: true, username: true } }) ?? {})
            : null;
        // Home placed this start by the person's own API key on somebody else's Machine.
        const startedByApiToken = !('authentication' in input) && admitted?.requesterStart?.placement === 'scoped';
        const restrictedPlacement = readRestrictedTargetForAccountCustody(effectiveAccessClass, machine.accessClass);
        // A sealed Review can use a Full installation while carrying only the Review's requester material.
        const restrictedTarget = input.restrictedReviewStartCodec ? restrictedPlacement
            : input.restrictedSessionSpawnCodec ?? restrictedPlacement
                ?? (admitted?.requesterStart?.placement === 'scoped' ? true : undefined);
        const startingSignInId = (restrictedTarget || input.restrictedReviewStartCodec) && input.accountId !== machine.accountId
            ? selection?.startingSignInId : undefined;
        // The same decision, kept for a sealed start: only Full on both sides takes the person's sign-in, and only for a start of their own.
        const sealsRequesterSignIn = input.restrictedSessionSpawnCodec && !admitted?.requesterStart?.startsWithoutSignIn
            && !restrictedPlacement;
        if (input.movesSession?.recapHandoff && (!input.restrictedSessionSpawnCodec || sealsRequesterSignIn
            || !admitted?.requesterStart?.startsWithoutSignIn || input.accountId === machine.accountId)) {
            throw refuse('handoff_recap_start', 'invalid_envelope');
        }
        const bindingIdentity = { custodianAccountId: machine.accountId, installationId: machine.installationId, accountEncryptionMode,
            ...(custodianDisplayName ? { custodianDisplayName } : {}),
            ...(restrictedTarget ? { restrictedTarget } : {}),
            ...(sealsRequesterSignIn ? { sealsRequesterSignIn: true as const } : {}),
            ...(selection?.workflowSessionStartAdmission ? { workflowSessionStartAdmission: selection.workflowSessionStartAdmission } : {}),
            ...(selection?.fullRequesterStart ? { fullRequesterStart: true as const } : {}),
            ...(selection?.restrictedWorkflowStart ? { restrictedWorkflowStart: true as const } : {}) };
        const workflowRequesterConfirmation = context.workflowRequesterConfirmation;
        const readsOnlyNamedContent = readsOnlyNamedContentV1({ ...bindingIdentity, accountId: input.accountId });
        const plainInput = context.requestEnvelope?.v === 1 ? context.requestEnvelope.input : undefined;
        const reviewProjectSourceId = input.actionId === REVIEW_START_ACTION_ID_V1 && readsOnlyNamedContent && plainInput !== undefined
            ? await inReadSnapshot(tx => readReviewStartProjectSourceIdInTx(tx, { accountId: input.accountId,
                serverIdentityId: input.serverIdentityId, machineId: input.machineId, target: input.target, reviewInput: plainInput })) : undefined;
        // The Home reads a plain start itself. An encrypted one is sealed to the computer, so there the person's client names its Runs.
        // A step keeps to what the start of its Run named.
        const workflowStartRuns = readsOnlyNamedContent && input.enrolledWorkflowRunStep
            ? selection?.pressedWorkflowStep?.workflowStartRuns ?? { runId: input.enrolledWorkflowRunStep.runId }
            : input.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && readsOnlyNamedContent
            ? context.requestEnvelope?.v === 1 ? readWorkflowStartRunsV1(context.requestEnvelope.input)
                : workflowRequesterConfirmation && { runId: workflowRequesterConfirmation.runId, sourceRunId: workflowRequesterConfirmation.sourceRunId,
                    reviewId: workflowRequesterConfirmation.reviewId }
            : undefined;
        const requesterBinding = input.requesterOperationRead
            ? ExternalActionExecutionAuthorizationBindingV1Schema.safeParse({ ...input, ...bindingIdentity }) : undefined;
        if (requesterBinding?.success === false) throw refuse('binding_shape', 'invalid_envelope', { cause: requesterBinding.error });
        const inputRecord = typeof context.input === "object" && context.input !== null && !Array.isArray(context.input)
            ? context.input as Readonly<Record<string, unknown>> : null;
        const presetOperation = isMachinePresetFiniteOperationActionIdV1(input.actionId);
        if (input.presetPreparationAdmission !== undefined && !presetOperation) {
            throw refuse('preset_admission_supplied');
        }
        const presetPreparationAdmission = input.presetPreparationAdmission;
        const presetApiPrincipal = presetOperation && !('authentication' in input)
            ? await this.verifyCurrentApiTokenPrincipal(input) : null;
        if (presetOperation) {
            // The envelope projector owns the exact public/private input projection.
            // Mint binds its typed result to the installed execution target and preset authority.
            if (!presetPreparationAdmission || presetPreparationAdmission.homeId !== input.serverIdentityId
                || (input.actionId === MACHINE_PRESET_PREPARE_ACTION_ID_V1
                    ? !('machineId' in presetPreparationAdmission) || presetPreparationAdmission.machineId !== input.machineId
                    : 'machineId' in presetPreparationAdmission)
                || input.target.kind !== 'machine' || input.target.machineId !== input.machineId) {
                throw refuse('preset_admission_binding');
            }
            const { admitMachinePresetFiniteOperationInTx } = await import('@/app/machines/managed/machinePresetService');
            const { ManagedMachineError } = await import('@/app/machines/managed/managedRows');
            if (input.actionId !== MACHINE_PRESET_PREPARE_ACTION_ID_V1 && machine.accountId !== input.accountId) {
                throw refuse('preset_image_custodian', 'credential_scope_denied', { failureCause: {
                    phase: 'machines.presets.archive', errorClass: 'Error', errorCode: 'credential_scope_denied',
                    nativeErrorReason: 'prepared_image_custodian_required', httpStatus: null,
                } });
            }
            try {
                await inTx(tx => admitMachinePresetFiniteOperationInTx(tx, { accountId: input.accountId, input: presetPreparationAdmission,
                    actionId: input.actionId === MACHINE_PRESET_PREPARE_ACTION_ID_V1 ? 'prepare' : 'archive',
                    authentication: { authenticationAuthority: 'authentication' in input && input.authentication.kind === 'account'
                        ? 'present_user' : 'account_automation', authenticationEvidence:
                        'authentication' in input ? input.authentication.evidence : presetApiPrincipal?.authenticationEvidence } }));
            } catch (error) {
                if (error instanceof ManagedMachineError) throw refuse('preset_admission', undefined, { cause: error });
                throw error;
            }
        }
        const automationId = input.actionId === 'workflow.trigger.run_now' && typeof inputRecord?.automationId === 'string'
            ? inputRecord.automationId : undefined;
        const scheduledSocialPostId = input.actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID && typeof inputRecord?.scheduledSocialPostId === 'string'
            ? inputRecord.scheduledSocialPostId : undefined;
        let scheduledSocialDraftRevision: number | undefined;
        if (input.actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID && inputRecord?.scheduledSocialDraftRevision !== undefined) {
            const selected = AutomationRunNowSocialTargetSchema.safeParse({
                scheduledSocialPostId, scheduledSocialDraftRevision: inputRecord.scheduledSocialDraftRevision,
            });
            if (!selected.success) throw refuse('automation_run_now_request');
            scheduledSocialDraftRevision = selected.data.scheduledSocialDraftRevision;
        }
        const nativeAdmission = context.deploymentNativeAdmission ?? projectDeploymentNativeAdmissionV1(input.actionId, context.input);
        if (input.deploymentCandidatePublication !== undefined) throw refuse('deployment_candidate_publication_supplied');
        if (input.deploymentEnvironmentOwnerAccountId !== undefined) throw refuse('deployment_environment_owner_supplied');
        if (input.deploymentBackupHistoryAudience !== undefined) throw refuse('deployment_backup_history_audience_supplied');
        const domainRoot = isDeploymentDomainChildActionIdV1(input.actionId);
        const ingressUpdateRoot = input.actionId === 'deployments.environments.update'
            && isDeploymentEnvironmentUpdateNativeAdmissionV1(nativeAdmission);
        const configureRoot = input.actionId === DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1;
        if (configureRoot && !isDeploymentBackupConfigureNativeAdmissionV1(nativeAdmission)) throw refuse('backup_configure_admission');
        const telemetryRoot = input.actionId === DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1;
        if (telemetryRoot && !isDeploymentTelemetryNativeAdmissionV1(nativeAdmission)) throw refuse('telemetry_admission');
        const nativeMemberRoot = input.actionId === 'deployments.restart' || input.actionId === 'deployments.backups.restore'
            || isDeploymentBackupActionIdV1(input.actionId);
        // Domain API roots need the canonical sealed requester projection first.
        if (domainRoot && !('authentication' in input)) throw refuse('domain_requester_authentication');
        if (domainRoot && (!(isDeploymentDomainNativeAdmissionV1(nativeAdmission) || isDeploymentDomainDnsNativeAdmissionV1(nativeAdmission))
            || nativeAdmission.actionId !== input.actionId)) {
            throw refuse('domain_native_admission');
        }
        const admittedPrincipal = context.workflowAdmission?.principal;
        const admittedApiPrincipal = admittedPrincipal && 'grant' in admittedPrincipal ? admittedPrincipal : null;
        const approvalMetadataRoot = isDeploymentApprovalMetadataPreparationActionIdV1(input.actionId);
        const moveDefinitionRoot = input.actionId === DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1;
        const mintApiTokenPrincipal = (nativeAdmission || input.actionId === 'deployments.targets.link' || approvalMetadataRoot || moveDefinitionRoot) && !('authentication' in input)
            ? admittedApiPrincipal ?? await this.verifyCurrentApiTokenPrincipal(input) : null;
        if ((nativeAdmission || input.actionId === 'deployments.targets.link' || approvalMetadataRoot || moveDefinitionRoot) && !('authentication' in input)
            && !mintApiTokenPrincipal) throw refuse('api_principal', 'invalid_token');
        let nativeSource: Readonly<{ id: string; revision: number }> | undefined;
        let deploymentEnvironmentOwnerAccountId: string | undefined;
        let deploymentBackupHistoryAudience: 'reader' | 'operator' | undefined;
        if (nativeAdmission) {
            const { admitDeploymentNativeRootEnvironmentInTx } = await import('@/app/deployments/deploymentRootEnvironmentAdmission');
            const environment = await admitDeploymentNativeRootEnvironmentInTx(db, { ...input, installationId: machine.installationId }, nativeAdmission, 'authentication' in input
                ? input.authentication.evidence : mintApiTokenPrincipal?.authenticationEvidence);
            if (!environment.ok) {
                throw refuse(environment.phase ? `native_root_environment.${environment.phase}` : 'native_root_environment', environment.code, { details: environment.placement?.details,
                    failureCause: environment.placement?.failureCause });
            }
            nativeSource = environment.source;
            deploymentBackupHistoryAudience = environment.backupHistoryAudience;
            if (isDeploymentBackupEvidenceActionIdV1(input.actionId)) {
                deploymentEnvironmentOwnerAccountId = environment.environmentOwnerAccountId;
            }
        }
        const reviewedCandidate = context.deploymentReview;
        let reviewedPublication;
        if (reviewedCandidate) {
            if (!('authentication' in input) || input.authentication.kind !== 'account'
                || input.sessionActionOrigin || input.workflowActionOrigin || !nativeAdmission || !nativeSource) {
                throw refuse('deployment_review_context');
            }
            const original = await this.verifyExternalActionExecutionAuthorization(reviewedCandidate.originalAuthorizationToken);
            const { admitReviewedDeploymentCandidateInTx } = await import('@/app/deployments/deploymentPreparationAuthorization');
            const admittedCandidate = await inTx(tx => admitReviewedDeploymentCandidateInTx(tx, {
                request: input, installationId: machine.installationId!, original, candidate: reviewedCandidate.candidate,
                environmentId: nativeAdmission.environmentId, source: nativeSource,
            }));
            if (!admittedCandidate) throw refuse('deployment_review_candidate');
            if (admittedCandidate === 'stale') throw refuse('deployment_review_stale', 'credential_scope_denied', {
                details: { deploymentReview: 'stale' },
            });
            reviewedPublication = admittedCandidate;
        } else if (context.workflowAdmission?.reviewedDeploymentCandidate && nativeAdmission && nativeSource) {
            reviewedPublication = {
                environmentId: nativeAdmission.environmentId,
                source: nativeSource,
                contentArtifactId: context.workflowAdmission.reviewedDeploymentCandidate.contentArtifactId,
                reviewed: context.workflowAdmission.reviewedDeploymentCandidate,
            };
        }
        let metadataEnvironmentId: string | undefined;
        let deploymentObservationReceiptId: string | undefined;
        let deploymentStopReceipt: ExternalActionExecutionAuthorizationBindingV1['deploymentStopReceipt'];
        try {
            deploymentStopReceipt = projectExternalActionDeploymentStopReceiptV1(input.actionId, inputRecord);
            metadataEnvironmentId = projectExternalActionDeploymentMetadataEnvironmentIdV1(input.actionId, inputRecord);
            // A receipt read by its own id binds that receipt's real Environment. The
            // storage read still authorizes the actor in that Environment; nothing widens.
            const receiptId = projectExternalActionDeploymentMetadataReceiptIdV1(input.actionId, inputRecord);
            if (input.actionId === DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1) {
                deploymentObservationReceiptId = receiptId;
            } else if (receiptId !== undefined) {
                const receipt = await db.deployment.findUnique({ where: { id: receiptId }, select: { environmentId: true } });
                if (!receipt) throw refuse('metadata_receipt');
                metadataEnvironmentId = receipt.environmentId;
            }
        } catch (error) {
            if (error instanceof ApiTokenOperationError) throw error;
            throw refuse('metadata_projection', undefined, { cause: error });
        }
        if (metadataEnvironmentId !== undefined && nativeAdmission && metadataEnvironmentId !== nativeAdmission.environmentId) {
            throw refuse('metadata_environment_mismatch');
        }
        // Observation reads, and a root declaring Environment reads, are admitted only
        // for a requester who can read the Environment.
        const { findActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
        const readableEnvironmentRoot = isDeploymentReceiptObservationActionIdV1(input.actionId)
            || findActionSpec(input.actionId)?.environmentScopedReads !== undefined;
        if (approvalMetadataRoot && !nativeAdmission || moveDefinitionRoot || readableEnvironmentRoot) {
            if (!metadataEnvironmentId) throw refuse('metadata_environment_missing');
            const { loadDeploymentEnvironmentInTx } = await import('../deployments/deploymentEnvironmentService');
            const { canDeployDeploymentEnvironment } = await import('../deployments/deploymentAdmission');
            const environment = await loadDeploymentEnvironmentInTx(db, input.accountId, input.serverIdentityId, metadataEnvironmentId, {
                authenticationAuthority: 'account_automation', authenticationEvidence: 'authentication' in input
                    ? input.authentication.evidence : mintApiTokenPrincipal?.authenticationEvidence,
            });
            if (!environment.ok || !readableEnvironmentRoot && !(isDeploymentControllerSetActionIdV1(input.actionId) || moveDefinitionRoot
                ? environment.admission.canManage && !environment.row.deletedAt
                : canDeployDeploymentEnvironment(environment.admission, environment.row))) {
                throw refuse('metadata_environment_admission');
            }
            if (deploymentStopReceipt && (environment.row.controllerMachineId !== input.machineId
                || !await db.deployment.findFirst({ where: { id: deploymentStopReceipt.deploymentId,
                    environmentId: metadataEnvironmentId, acceptedControllerMachineId: input.machineId,
                    acceptedControllerInstallationId: machine.installationId }, select: { id: true } }))) {
                throw refuse('stop_receipt_controller', 'target_unavailable');
            }
        }
        const comparison = input.deploymentReadAdmission && 'telemetryComparison' in input.deploymentReadAdmission
            ? input.deploymentReadAdmission.telemetryComparison : undefined;
        const environmentId = metadataEnvironmentId ?? comparison?.environmentId ?? nativeAdmission?.environmentId;
        if (input.environmentId !== undefined && input.environmentId !== environmentId) {
            throw refuse('environment_mismatch');
        }
        let managedAdmission = input.managedAdmission;
        if (managedAdmission?.actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1) {
            const { readServerGuestCliIdentity } = await import('@/app/runtime/serverRelease');
            managedAdmission = { ...managedAdmission,
                input: { ...managedAdmission.input, guestCli: readServerGuestCliIdentity() } };
        }
        if (managedAdmission && 'authority' in managedAdmission && managedAdmission.authority !== undefined) {
            throw refuse('managed_admission_authority_supplied');
        }
        // This is a Home decision, never an invocation author's approval bypass.
        if (input.managedAcquireDelegation !== undefined) throw refuse('managed_acquire_delegation_supplied');
        const managedAcquireDelegation = context.managedMachineAdmission?.managedAcquireDelegation;
        const sessionPresetAcquisition = context.managedMachineAdmission?.sessionPresetAcquisition;
        const presetController = readSessionPresetControllerV1(sessionPresetAcquisition);
        if (!sameStrictJsonValue(input.sessionPresetAcquisition, sessionPresetAcquisition)
            || sessionPresetAcquisition && (input.actionId !== 'session.spawn_new'
                || sessionPresetAcquisition.selection.homeId !== input.serverIdentityId
                || (presetController ? presetController.machineId !== input.machineId || presetController.installationId !== machine.installationId
                    : input.accountId !== machine.accountId))) {
            throw refuse('session_preset_acquisition');
        }
        let managedAccountExecutor: ExternalActionExecutionAuthorizationBindingV1['managedAccountExecutor'];
        if (input.actionId === 'machines.managed.power.set' || input.actionId === 'machines.managed.delete') {
            const { ExternalActionManagedControlAdmissionV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
            const { qualifyExternalActionManagedAccountExecutorInTx } = await import('./externalActionManagedAdmission');
            const { ManagedMachineError, sameManagedInput } = await import('@/app/machines/managed/managedRows');
            try {
                const projection = context.input === undefined ? managedAdmission
                    : ExternalActionManagedControlAdmissionV1Schema.parse({ actionId: input.actionId, input: context.input });
                if (projection !== undefined) {
                    const control = ExternalActionManagedControlAdmissionV1Schema.parse(projection);
                    if (managedAdmission && !sameManagedInput(managedAdmission, control)) throw refuse('managed_control_input');
                    managedAdmission = control;
                    if ('when' in control.input && control.input.when === 'after-idle') {
                        managedAccountExecutor = await qualifyExternalActionManagedAccountExecutorInTx(db, input, control);
                    }
                }
            } catch (error) {
                if (error instanceof ManagedMachineError) throw refuse('managed_control', undefined, { cause: error });
                throw error;
            }
        }
        if (context.managedCreationRecovery) {
            if (!managedAdmission || managedAdmission.actionId !== 'machines.managed.cancel'
                && managedAdmission.actionId !== 'machines.managed.delete') throw refuse('managed_creation_recovery');
            managedAdmission = { ...managedAdmission, authority: 'creator_recovery' };
        }
        // A caller cannot grant itself child dispatch, even on an otherwise valid root.
        if (input.deploymentChildRoot !== undefined) throw refuse('deployment_child_root_supplied');
        const deploymentChildRoot = isDeploymentChildRootActionIdV1(input.actionId, input.deploymentPreparationAdmission)
            || input.actionId === 'deployments.environments.update' && isDeploymentEnvironmentUpdateNativeAdmissionV1(nativeAdmission)
                && nativeAdmission.mode === 'preview' && nativeAdmission.defaultsFor === 'backups';
        // Home alone chooses the reviewed children this root is approved with, once, here.
        if (input.deploymentReviewedChildPlan !== undefined) throw refuse('deployment_reviewed_child_plan_supplied');
        const deploymentReviewedChildPlan = selectDeploymentReviewedChildPlanV1({ ...input, deploymentNativeAdmission: nativeAdmission });
        // V2 encrypted `session.spawn_new` envelopes carry only the stripped
        // `sessionSpawnAdmission` projection as `context.input` (`canonical_admission`),
        // not the full plaintext input; retain the envelope-bound defaults/checkout
        // projections already parsed from the sealed V2 envelope.
        const strippedCanonicalSpawnInput = input.actionId === 'session.spawn_new'
            && context.sessionSpawnInputKind === 'canonical_admission';
        const projectSessionDefaultsAdmission = context.input === undefined || strippedCanonicalSpawnInput
            ? input.projectSessionDefaultsAdmission
            : projectExternalActionProjectSessionDefaultsAdmissionV1(input.actionId, context.input);
        if (input.projectSessionDefaultsAdmission !== undefined
            && !sameStrictJsonValue(input.projectSessionDefaultsAdmission, projectSessionDefaultsAdmission)) {
            throw refuse('project_session_defaults');
        }
        const projectSourceCheckoutId = context.input === undefined || strippedCanonicalSpawnInput
            ? input.projectSourceCheckoutId
            : projectExternalActionProjectSourceCheckoutIdV1(input.actionId, context.input);
        if (input.projectSourceCheckoutId !== undefined && projectSourceCheckoutId !== input.projectSourceCheckoutId) {
            throw refuse('project_source_checkout');
        }
        const reviewDocumentSubject = context.input === undefined
            ? input.reviewDocumentSubject
            : projectExternalActionReviewDocumentSubjectV1(input.actionId, context.input);
        if (input.reviewDocumentSubject !== undefined && !sameStrictJsonValue(input.reviewDocumentSubject, reviewDocumentSubject)) {
            throw refuse('review_document_subject');
        }
        const projectSourceSetupRead = context.input === undefined
            ? input.projectSourceSetupRead
            : projectExternalActionProjectSourceSetupReadV1(input.actionId, context.input);
        if (input.projectSourceSetupRead && !sameStrictJsonValue(input.projectSourceSetupRead, projectSourceSetupRead)) {
            throw refuse('project_source_setup_read');
        }
        const envelope = context.requestEnvelope;
        if (input.quietReportHomeRead !== undefined) throw refuse('quiet_report_home_read_supplied', 'invalid_envelope');
        let quietReportHomeRead;
        try {
            quietReportHomeRead = envelope ? projectExternalActionQuietReportHomeReadEnvelopeV1({ actionId: input.actionId, envelope }) : undefined;
        } catch {
            throw refuse('quiet_report_home_read', 'invalid_envelope');
        }
        const inPlaceWorkspaceId = 'credentialId' in input && input.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
            && input.target.kind === 'machine' && envelope
            ? envelope.v === 1 ? projectExternalActionInPlaceWorkspaceIdV1(input.actionId, envelope.input) : envelope.inPlaceWorkspaceId
            : undefined;
        const gitHubAppCloneSelection = context.input === undefined || strippedCanonicalSpawnInput
            ? input.gitHubAppCloneSelection
            : projectExternalActionGitHubAppCloneSelectionV1(input.actionId, context.input);
        if (input.gitHubAppCloneSelection !== undefined
            && !sameStrictJsonValue(input.gitHubAppCloneSelection, gitHubAppCloneSelection)) {
            throw refuse('github_app_clone_selection');
        }
        if ('contributedActionId' in input && input.contributedActionId !== undefined) {
            throw refuse('contributed_action_id_supplied');
        }
        let contributedActionId: QualifiedPluginActionId | undefined;
        if (input.actionId === ACTION_INVOKE_ACTION_ID_V1) {
            const inputAction = inputRecord?.action === undefined ? undefined
                : PluginContributionIdentityV1Schema.safeParse(inputRecord.action);
            if (inputAction && !inputAction.success) throw refuse('contributed_action_input', 'invalid_envelope');
            const resolved = context.contributedAction ?? inputAction?.data
                ?? (input.deploymentReadAdmission?.actionId === ACTION_INVOKE_ACTION_ID_V1
                    ? input.deploymentReadAdmission.action : undefined);
            if (!resolved && (context.input !== undefined || !('authentication' in input))) {
                throw refuse('contributed_action_missing', 'invalid_envelope');
            }
            if (resolved) {
                const qualified = formatQualifiedPluginActionId(resolved);
                if ((context.contributedAction && formatQualifiedPluginActionId(context.contributedAction) !== qualified)
                    || (inputAction?.success && formatQualifiedPluginActionId(inputAction.data) !== qualified)
                    || (input.deploymentReadAdmission?.actionId === ACTION_INVOKE_ACTION_ID_V1
                        && formatQualifiedPluginActionId(input.deploymentReadAdmission.action) !== qualified)) {
                    throw refuse('contributed_action_mismatch', 'invalid_envelope');
                }
                contributedActionId = qualified;
            }
        }
        if (contributedActionId === TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1 && !comparison) {
            throw refuse('read_admission_missing', 'invalid_envelope');
        }
        if ('designBuildArtifactId' in input) throw refuse('design_build_destination_supplied', 'invalid_envelope');
        let designBuildArtifactId: string | undefined;
        if (contributedActionId === formatQualifiedPluginActionId(DESIGN_BUILD_SAVE_ACTION_REF_V1)
            || (envelope?.v === 2 && envelope.designBuildArtifactId !== undefined)) {
            try {
                designBuildArtifactId = envelope && projectExternalActionDesignBuildEnvelopeArtifactIdV1({
                    actionId: input.actionId, envelope,
                });
            } catch {
                throw refuse('design_build_destination', 'invalid_envelope');
            }
            if (designBuildArtifactId === undefined) throw refuse('design_build_destination', 'invalid_envelope');
        }
        if ('reviewCommentPublicationSelection' in input) throw refuse('review_comment_publication_selection_supplied');
        const reviewCommentPublicationSelection = 'credentialId' in input && envelope
            ? projectExternalActionReviewCommentPublicationEnvelopeSelectionV1({ actionId: input.actionId, envelope }) : undefined;
        if ('sessionPluginChild' in input) throw refuse('session_plugin_child_supplied');
        const sessionPluginChild = contributedActionId && 'authentication' in input ? projectExternalActionSessionPluginChildV1({
            actionId: input.actionId, envelope, sessionActionOrigin: input.sessionActionOrigin }) : undefined;
        if ('verifiedPresentSessionInput' in input) throw refuse('verified_present_session_input_supplied');
        const presentAccountInput = context.verifiedPresentAccountCredential === true && envelope !== undefined
            && !envelope.pluginInvocation && 'authentication' in input && !input.approvalDecisionAdmission && !input.homeMcp;
        let managedPersonStartDigest: string | undefined;
        if (presentAccountInput && input.actionId === MANAGED_ACQUIRE_ACTION_ID_V1
            && input.authentication.kind === 'account' && !managedAcquireDelegation
            && isOriginalExternalActionCustody(input) && input.target.kind === 'machine'
            && input.target.machineId === input.machineId && bindingIdentity.custodianAccountId === input.accountId) {
            // Carry the person's exact App Start into enrollment.
            const { readExternalActionManagedAcquireAdmission } = await import('./externalActionManagedAdmission');
            const pressed = readExternalActionManagedAcquireAdmission(envelope);
            const review = pressed && resolveManagedAcquireReviewV1(pressed.input);
            if (pressed && review && review.homeId === input.serverIdentityId && review.controller?.machineId === input.machineId
                && review.controller.installationId === bindingIdentity.installationId) {
                managedPersonStartDigest = computeActionInputApprovalDigestV1(MANAGED_ACQUIRE_ACTION_ID_V1, {
                    input: pressed.input, continuationPresent: pressed.continuationPresent,
                });
            }
        }
        const verifiedPresentSessionInput = presentAccountInput && isOriginalSessionInputExternalActionCustody(input);
        // The app addresses a message to the computer, and sealed input doesn't show Home the Session. Only the person's
        // own computer may name it: on somebody else's, that computer could claim the message for another Session.
        const presentOwnMachineSessionInput = presentAccountInput && isOriginalExternalActionCustody(input)
            && input.actionId === 'session.message.send' && input.target.kind === 'machine'
            && input.target.machineId === input.machineId && bindingIdentity.custodianAccountId === input.accountId;
        if ('verifiedPresentSessionSpawnCreationTag' in input) throw refuse('verified_present_session_spawn_supplied');
        const verifiedPresentSessionSpawnCreationTag = context.verifiedPresentAccountCredential === true
            && envelope && !envelope.pluginInvocation && !envelope.sessionSpawnAdmission?.managedPresetAcquisition
            && isOriginalAccountSessionSpawnCustodyV1(input)
            ? envelope.v === 1 ? projectPresentSessionSpawnFirstInputCreationTagV1(envelope.input, input.requestId)
                : envelope.sessionSpawnFirstInputCreationTag
            : undefined;
        const parsedBinding = requesterBinding ?? ExternalActionExecutionAuthorizationBindingV1Schema.safeParse({
            ...input, ...bindingIdentity,
            ...(verifiedPresentSessionInput ? { verifiedPresentSessionInput: true } : {}),
            ...(verifiedPresentSessionSpawnCreationTag ? { verifiedPresentSessionSpawnCreationTag } : {}),
            ...(workflowRequesterConfirmation ? { workflowRequesterConfirmation } : {}),
            ...(workflowStartRuns ? { workflowStartRuns } : {}),
            ...(reviewProjectSourceId ? { reviewProjectSourceId } : {}),
            ...(contributedActionId ? { contributedActionId } : {}),
            ...(designBuildArtifactId === undefined ? {} : { designBuildArtifactId }),
            ...(reviewCommentPublicationSelection ? { reviewCommentPublicationSelection } : {}),
            ...(sessionPluginChild ? { sessionPluginChild } : {}),
            ...(presetPreparationAdmission ? { presetPreparationAdmission } : {}),
            ...(projectSessionDefaultsAdmission ? { projectSessionDefaultsAdmission } : {}),
            ...(quietReportHomeRead ? { quietReportHomeRead } : {}),
            ...(projectSourceCheckoutId === undefined ? {} : { projectSourceCheckoutId }),
            ...(projectSourceSetupRead === undefined ? {} : { projectSourceSetupRead }),
            ...(reviewDocumentSubject === undefined ? {} : { reviewDocumentSubject }),
            ...(inPlaceWorkspaceId === undefined ? {} : { inPlaceWorkspaceId }),
            ...(gitHubAppCloneSelection === undefined ? {} : { gitHubAppCloneSelection }),
            ...(deploymentChildRoot ? { deploymentChildRoot: true } : {}),
            ...(deploymentReviewedChildPlan ? { deploymentReviewedChildPlan } : {}),
            ...(managedAdmission ? { managedAdmission } : {}),
            ...(managedAcquireDelegation ? { managedAcquireDelegation } : {}),
            ...(managedAccountExecutor ? { managedAccountExecutor } : {}),
            ...(automationId ? { automationId } : {}),
            ...(scheduledSocialPostId ? { scheduledSocialPostId } : {}),
            ...(scheduledSocialDraftRevision === undefined ? {} : { scheduledSocialDraftRevision }),
            ...(environmentId ? { environmentId } : {}),
            ...(deploymentObservationReceiptId ? { deploymentObservationReceiptId } : {}),
            ...(deploymentStopReceipt ? { deploymentStopReceipt } : {}),
            ...((nativeAdmission && 'kind' in nativeAdmission && (nativeAdmission.kind === 'promote' || nativeAdmission.kind === 'serviceCopies')
                || ingressUpdateRoot || configureRoot || telemetryRoot || domainRoot && (isDeploymentDomainNativeAdmissionV1(nativeAdmission) || isDeploymentDomainDnsNativeAdmissionV1(nativeAdmission))
                || nativeMemberRoot && nativeAdmission && 'kind' in nativeAdmission
                    && (nativeAdmission.kind === 'restart' || nativeAdmission.kind === 'restore' || nativeAdmission.kind === 'backup'))
                ? { deploymentNativeAdmission: nativeAdmission } : {}),
            ...(deploymentEnvironmentOwnerAccountId ? { deploymentEnvironmentOwnerAccountId } : {}),
            ...(deploymentBackupHistoryAudience ? { deploymentBackupHistoryAudience } : {}),
            ...(reviewedPublication ? { deploymentCandidatePublication: reviewedPublication }
                : nativeAdmission && nativeSource && deploymentOperationForRootActionV1(input.actionId) !== undefined ? { deploymentCandidatePublication: createDeploymentCandidatePublicationV1({
                ...input, environmentId: nativeAdmission.environmentId, source: nativeSource,
            }) } : {}),
        });
        if (!parsedBinding.success) {
            const invalidCollectorEnvelope = input.telemetryCollectorCodec
                && parsedBinding.error.issues.some(issue => issue.path[0] === 'deploymentTelemetryRead');
            throw refuse('binding_shape', invalidCollectorEnvelope ? 'invalid_envelope' : undefined, { cause: parsedBinding.error });
        }
        let supplied = parsedBinding.data;
        if (context.requestEnvelope?.v === 1 && context.requestEnvelope.workflowRunProviderSignIns) {
            const scopedRunStart = supplied.actionId === EXECUTION_RUN_START_ACTION_ID_V1 && isScopedDetachedRunBindingV1(supplied);
            if (supplied.accountEncryptionMode !== 'plain'
                || !(isRestrictedWorkflowStartBindingV1(supplied) || scopedRunStart || isScopedReviewStartBindingV1(supplied))) {
                throw refuse('plain_run_provider_sign_ins', 'invalid_envelope');
            }
        }
        // Link's private input names the Environment; only Home derives its owner.
        if (input.deploymentLinkAdmission) throw refuse('deployment_link_admission_supplied');
        if (input.deploymentDatabaseAccess !== undefined) throw refuse('deployment_database_access_supplied');
        if (input.deploymentTelemetryRead !== undefined) throw refuse('deployment_telemetry_read_supplied');
        let linkEnvironmentId: string | undefined;
        let linkReplacement: import('@happier-dev/protocol/actions/externalActionApi').DeploymentLinkReplacementV1 | undefined;
        if (supplied.actionId === 'deployments.targets.link') {
            const { projectExternalActionDeploymentLinkEnvironmentIdV1, projectExternalActionDeploymentLinkReplacementV1 } = await import('@happier-dev/protocol/actions/externalActionApi');
            linkEnvironmentId = context.input === undefined ? context.deploymentLinkEnvironmentId
                : projectExternalActionDeploymentLinkEnvironmentIdV1(supplied.actionId, context.input);
            if (!linkEnvironmentId || context.deploymentLinkEnvironmentId !== undefined
                && context.deploymentLinkEnvironmentId !== linkEnvironmentId) throw refuse('deployment_link_environment');
            linkReplacement = context.input === undefined ? context.deploymentLinkReplacement
                : projectExternalActionDeploymentLinkReplacementV1(supplied.actionId, context.input);
            if (context.input !== undefined && context.deploymentLinkReplacement !== undefined
                && !sameStrictJsonValue(context.deploymentLinkReplacement, linkReplacement)) throw refuse('deployment_link_replacement');
        }
        // Link, preparation, registry and read admission have one owner, which a
        // person-presented relay of this root runs again.
        const { admitDeploymentRootBindingInTx } = await import('@/app/deployments/deploymentRootEnvironmentAdmission');
        const bindingAdmission = await admitDeploymentRootBindingInTx(db, supplied, {
            ...(linkEnvironmentId ? { linkEnvironmentId } : {}),
            workflowAdmitted: context.workflowAdmission !== undefined,
            authenticationEvidence: 'authentication' in supplied ? supplied.authentication.evidence : undefined,
            linkAuthenticationEvidence: 'authentication' in supplied
                ? supplied.authentication.evidence : mintApiTokenPrincipal?.authenticationEvidence,
            callerAuthority: context.callerAuthority,
        });
        if (!bindingAdmission.ok) throw refuse(bindingAdmission.phase ? `root_binding.${bindingAdmission.phase}` : 'root_binding', bindingAdmission.code, { details: bindingAdmission.placement?.details,
            failureCause: bindingAdmission.placement?.failureCause });
        if (bindingAdmission.deploymentLinkAdmission || bindingAdmission.deploymentDatabaseAccess || bindingAdmission.deploymentTelemetryRead) {
            supplied = ExternalActionExecutionAuthorizationBindingV1Schema.parse({ ...supplied,
                ...(bindingAdmission.deploymentLinkAdmission ? { deploymentLinkAdmission: { ...bindingAdmission.deploymentLinkAdmission,
                    ...(linkReplacement ? { replacement: linkReplacement } : {}) } } : {}),
                ...(bindingAdmission.deploymentDatabaseAccess ? { deploymentDatabaseAccess: bindingAdmission.deploymentDatabaseAccess } : {}),
                ...(bindingAdmission.deploymentTelemetryRead ? { deploymentTelemetryRead: bindingAdmission.deploymentTelemetryRead } : {}) });
        }
        const workspaceSyncRequest = context.workspaceSyncAdmission ?? projectWorkspaceSyncAdmissionInputV1(input.actionId, context.input);
        // Callers cannot supply Home-produced facts, including when no source was selected.
        if (input.workspaceSyncAdmission) throw refuse('workspace_sync_admission_supplied');
        const bindWorkspaceSyncSource = async (callerAuthority: import('@happier-dev/protocol/actions/metadata').ActionRequiredAuthority) => {
            if (!workspaceSyncRequest) return;
            const workspaceSyncAdmission = await readWorkspaceSyncAdmissionInTx(db, {
                binding: supplied, request: workspaceSyncRequest, callerAuthority });
            if (!workspaceSyncAdmission) throw refuse('workspace_sync_admission');
            supplied = ExternalActionExecutionAuthorizationBindingV1Schema.parse({ ...supplied, workspaceSyncAdmission });
        };
        if (supplied.managedContinuation && context.managedCreationAdmission) {
            const { readSelectedManagedCreationChildAdmission } = await import('./externalActionManagedAdmission');
            if (!readSelectedManagedCreationChildAdmission(context.managedCreationAdmission, supplied)) {
                throw refuse('managed_creation_child', 'target_unavailable');
            }
            // The selected root owns identity, grant, ceiling and Session source.
            // A child request cannot replace those facts with its own body fields.
            const principal = context.managedCreationAdmission.principal;
            const admittedBinding = { ...supplied };
            if (!('authentication' in admittedBinding)) delete admittedBinding.parentTokenId;
            delete admittedBinding.sessionActionOrigin;
            delete admittedBinding.sessionActionSource;
            delete admittedBinding.workflowActionOrigin;
            supplied = ExternalActionExecutionAuthorizationBindingV1Schema.parse({ ...admittedBinding,
                ...('authentication' in principal ? { authentication: principal.authentication }
                    : { principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
                        ...(principal.parentTokenId == null ? {} : { parentTokenId: principal.parentTokenId }) }),
                ...('sessionActionOrigin' in principal && principal.sessionActionOrigin ? { sessionActionOrigin: principal.sessionActionOrigin } : {}),
                ...(context.managedCreationAdmission.sessionActionSource
                    ? { sessionActionSource: context.managedCreationAdmission.sessionActionSource } : {}),
                ...('workflowActionOrigin' in principal && principal.workflowActionOrigin ? { workflowActionOrigin: principal.workflowActionOrigin } : {}),
            });
            return this.issueExternalActionExecutionAuthorization(supplied, bindingAdmission.deploymentReadArtifactIds);
        }
        if ('authentication' in supplied) {
            const { isOriginalTerminalExecutionAction, hasCurrentOriginalSessionActionTargetInTx, hasCurrentExternalActionSessionSource,
                verifyCurrentExternalActionPrincipalInTx, readExternalActionBindingAuthority } = await import('./externalActionExecutionAuthorization');
            if (supplied.authentication.kind === 'terminal'
                && !isOriginalTerminalExecutionAction(supplied.actionId, supplied) && !supplied.workflowActionOrigin) {
                throw refuse('terminal_action');
            }
            if (!context.workflowAdmission && !selection?.pressedWorkflowStep && !await this.isSignedCredentialCurrent(db, { accountId: supplied.accountId,
                tokenEpoch: supplied.authentication.tokenEpoch, expectedAccountMode, signInId: startingSignInId })) {
                throw refuse('signed_credential_epoch', 'invalid_token');
            }
            if (!await hasCurrentOriginalSessionActionTargetInTx(db, supplied)) throw refuse('original_session_target', 'target_unavailable');
            if (supplied.handoffAdmission) {
                const { readCurrentExternalActionHandoffBindingInTx } = await import('./externalActionExecutionAuthorization');
                if (!await readCurrentExternalActionHandoffBindingInTx(db, { accountId: supplied.accountId,
                    handoffAdmission: supplied.handoffAdmission })) throw refuse('handoff_binding');
            }
            if (supplied.sessionActionOrigin) {
                const source = supplied.sessionActionSource;
                if (!source || supplied.handoffAdmission && (source.machineId !== supplied.handoffAdmission.sourceMachineId
                    || source.installationId !== supplied.handoffAdmission.sourceInstallationId)) throw refuse('session_action_source');
                const nativeRelease = supplied.actionId === 'machines.managed.credentials.install'
                    && supplied.managedAdmission?.actionId === supplied.actionId
                    && supplied.managedAdmission.input.operation === 'release';
                const admittedSource = selection?.admittedSource;
                const sameSource = admittedSource?.accountId === supplied.accountId
                    && admittedSource.requestId === supplied.requestId
                    && admittedSource.sourceSessionId === supplied.sessionActionOrigin.caller.sessionId
                    && admittedSource.machineId === source.machineId
                    && admittedSource.installationId === source.installationId;
                const current = nativeRelease
                    ? await hasCurrentExternalActionSessionSource(supplied)
                    : supplied.handoffContinuation
                    ? await hasCurrentSessionScopedMachineAccessInTx({ tx: db, accountId: supplied.accountId,
                        machineId: source.machineId, sessionId: supplied.sessionActionOrigin.caller.sessionId })
                    : sameSource || await hasCurrentSessionActionRpcSourceBinding({ accountId: supplied.accountId, ...source,
                        sourceSessionId: supplied.sessionActionOrigin.caller.sessionId,
                        resolveCurrentSessionMachine: context.resolveCurrentSessionMachine });
                if (!current) throw refuse('session_action_source_current', 'target_unavailable');
            }
            if (supplied.workflowActionOrigin && !context.workflowAdmission && !selection?.workflowSessionStartAdmission) {
                const { hasCurrentExternalActionWorkflowOriginInTx } = await import('./externalActionExecutionAuthorization');
                if (!await hasCurrentExternalActionWorkflowOriginInTx(db, supplied)) {
                    throw refuse('workflow_origin');
                }
            }
            // HTTP issuance and direct daemon dispatch share this mint. Reuse
            // its current principal reader before issuing any decision root.
            if ((DECISION_ACTION_IDS as readonly string[]).includes(supplied.actionId)
                && !await verifyCurrentExternalActionPrincipalInTx(db, supplied)) {
                throw refuse('decision_principal');
            }
            if (workspaceSyncRequest) {
                const principal = await verifyCurrentExternalActionPrincipalInTx(db, supplied);
                if (!principal) throw refuse('workspace_sync_principal', 'invalid_token');
                await bindWorkspaceSyncSource(principal.authority);
            }
            const browserAdmission = await admitExternalActionBrowserSessionInTx(db, { binding: supplied, actionInput: context.input,
                browserSessionId: context.browserSessionId, authentication: { env: process.env,
                    authority: readExternalActionBindingAuthority(supplied),
                    authenticationEvidence: supplied.authentication.evidence, tokenEpoch: supplied.authentication.tokenEpoch } });
            if (!browserAdmission) {
                throw refuse('browser_session', 'target_unavailable');
            }
            if (supplied.restrictedSessionSpawnCodec) {
                const selection = supplied.restrictedSpawnBeforeActionSelection;
                if (selection === undefined) throw refuse('restricted_before_action_selection', 'credential_scope_denied');
                const { isCurrentRestrictedSpawnBeforeActionSelectionInTx } = await import('../automations/automationActionAdmissionService');
                if (!await inReadSnapshot(tx => isCurrentRestrictedSpawnBeforeActionSelectionInTx(tx, {
                    accountId: supplied.accountId, actionId: supplied.actionId, selection,
                }))) throw refuse('restricted_before_action_currentness', 'source_changed');
            }
            const workSignInId = startingSignInId === undefined ? undefined
                : await inTx(tx => ensureOtherComputerSignInInTx(tx, supplied.accountId, supplied.machineId));
            return this.issueExternalActionExecutionAuthorization({ ...supplied, ...browserAdmission },
                bindingAdmission.deploymentReadArtifactIds, workSignInId, presentOwnMachineSessionInput, signedInArtifactLink,
                { managedPersonStartDigest, restrictedSpawnPublisherSignInId: selection?.restrictedSpawnPublisherSignInId });
        }
        // A verified assigned Run spends its signed admission; revocation is
        // considered when admitting the next job, not again for each finite leaf.
        const principal = admittedApiPrincipal ?? mintApiTokenPrincipal ?? presetApiPrincipal ?? await this.verifyCurrentApiTokenPrincipal(supplied);
        if (!principal) throw refuse('api_principal_current', 'invalid_token');
        const qualifiedAction = parseQualifiedPluginActionId(supplied.actionId);
        const contributedQualifiedId = qualifiedAction ? supplied.actionId : supplied.contributedActionId;
        if (!isApiTokenGrantWithinV1(supplied.grant, principal.grant)) throw refuse('grant_ceiling');
        if (supplied.automationId !== automationId) throw refuse('automation_id');
        if (supplied.actionId === 'deployments.deploy') {
            // New roots use the current Source/controller admission. Issued
            // native-fact verification retains its separate lifecycle rules.
            if (!environmentId || supplied.target.kind !== 'machine' || supplied.target.machineId !== supplied.machineId) {
                throw refuse('deploy_target');
            }
            const { loadDeploymentEnvironmentInTx } = await import('../deployments/deploymentEnvironmentService');
            const { canDeployDeploymentEnvironment, admitDeploymentMachineInTx } = await import('../deployments/deploymentAdmission');
            const environment = await loadDeploymentEnvironmentInTx(db, supplied.accountId, supplied.serverIdentityId, environmentId, {
                authenticationAuthority: 'account_automation', authenticationEvidence: principal.authenticationEvidence,
            });
            if (!environment.ok || !canDeployDeploymentEnvironment(environment.admission, environment.row)
                || environment.row.controllerMachineId !== supplied.machineId
                || await admitDeploymentMachineInTx(db, environment.admission.owner, supplied.machineId, 'controller', supplied.installationId)) {
                throw refuse('deploy_environment');
            }
        }
        const { readExternalActionCredentialActionId, hasCurrentOriginalSessionActionTargetInTx } = await import('./externalActionExecutionAuthorization');
        const usageParent = context.usageCollectorParent;
        if (supplied.usageCollectorParent && (!usageParent || 'authentication' in usageParent
            || supplied.usageCollectorParent.requestId !== usageParent.requestId
            || supplied.usageCollectorParent.requestEnvelopeDigest !== usageParent.requestEnvelopeDigest
            || supplied.credentialId !== usageParent.credentialId || supplied.principalId !== usageParent.principalId
            || !sameStrictJsonValue(supplied.grant, usageParent.grant))) throw refuse('usage_collector_parent');
        const admission = supplied.usageCollectorParent ? { ok: true as const } : evaluateApiTokenGrantV1({ grant: supplied.grant,
            actionId: qualifiedAction ? "action.invoke" : readExternalActionCredentialActionId(supplied), contributedQualifiedId,
            contributedActionAdmission: 'pre_open',
            automationAdmission: 'pre_open',
            ...(context.sessionSpawnInputKind === undefined ? {} : {
                sessionSpawnInputKind: context.sessionSpawnInputKind,
            }),
            target: supplied.target, targetMachineId: supplied.machineId,
            automationId,
            ...(environmentId ? { environmentId, ...(API_TOKEN_ENVIRONMENT_ACTION_IDS_V1.some(id => id === supplied.actionId)
                ? { environmentAdmission: 'pre_open' as const } : {}) } : {}),
            ...(supplied.actionId === "session.spawn_new" && !supplied.handoffContinuation && context.input !== undefined ? { spawnInput: context.input } : {}),
        });
        if (!admission.ok) throw refuse('grant', undefined, { grantReason: admission.reason });
        const handoff = supplied.handoffAdmission;
        if (supplied.actionId === SESSION_HANDOFF_ACTION_ID_V1 && handoff
            && !supplied.handoffPreflight && !supplied.handoffContinuation
            && handoff.targetMachineId !== handoff.sourceMachineId
            && !isApiTokenGrantTargetMemberV1(supplied.grant, { kind: 'machine', machineId: handoff.targetMachineId })) {
            const reason = 'target_not_granted';
            throw refuse('grant', undefined, { grantReason: reason, details: { reason } });
        }
        if (supplied.target.kind === 'session' && !await hasCurrentOriginalSessionActionTargetInTx(db, supplied)) {
            throw refuse('original_session_target', 'target_unavailable');
        }
        await bindWorkspaceSyncSource(principal.authority);
        const browserAdmission = await admitExternalActionBrowserSessionInTx(db, { binding: supplied, actionInput: context.input,
            browserSessionId: context.browserSessionId, authentication: { env: process.env, authority: principal.authority,
                authenticationEvidence: principal.authenticationEvidence, apiTokenGrant: principal.grant } });
        if (!browserAdmission) {
            throw refuse('api_browser_session', 'target_unavailable');
        }
        if (startedByApiToken) {
            // The key ends here. Behind it the start is the person's work on that Machine, under the one sign-in listed
            // for it; the key's id stays only to say who started the Session.
            const { principalId: _principalId, credentialId: startedByApiTokenId, grant: _grant, patSurface: _patSurface,
                parentTokenId: _parentTokenId, ...start } = supplied;
            const firstInputCreationTag = projectPresentSessionSpawnFirstInputCreationTagV1(context.input, supplied.requestId);
            const { tokenEpoch, signInId } = await inTx(async tx => {
                const { tokenEpoch } = await tx.account.findUniqueOrThrow({ where: { id: supplied.accountId }, select: { tokenEpoch: true } });
                return { tokenEpoch, signInId: await ensureOtherComputerSignInInTx(tx, supplied.accountId, supplied.machineId) };
            });
            return this.issueExternalActionExecutionAuthorization(ExternalActionExecutionAuthorizationBindingV1Schema.parse({
                ...start, ...browserAdmission, startedByApiTokenId,
                ...(firstInputCreationTag ? { verifiedPresentSessionSpawnCreationTag: firstInputCreationTag } : {}),
                ...context.apiTokenStartChoices,
                authentication: { kind: 'terminal', tokenEpoch,
                    ...(principal.authenticationEvidence ? { evidence: principal.authenticationEvidence } : {}) },
            }), bindingAdmission.deploymentReadArtifactIds, signInId);
        }
        return this.issueExternalActionExecutionAuthorization({ ...supplied, ...browserAdmission },
            bindingAdmission.deploymentReadArtifactIds, undefined, false, signedInArtifactLink);
    }

    private async issueExternalActionExecutionAuthorization(
        binding: ExternalActionExecutionAuthorizationBindingV1,
        deploymentReadArtifactIds?: readonly string[],
        requesterSignInId?: string,
        presentOwnMachineSessionInput = false,
        signedInArtifactLink?: true,
        homeClaims?: Readonly<{ managedPersonStartDigest?: string; restrictedSpawnPublisherSignInId?: string }>,
    ): Promise<ExternalActionExecutionAuthorizationV1> {
        if (!this.externalActionExecutionAuthorizationTokens) throw new Error('Auth module not initialized');
        const token = await this.externalActionExecutionAuthorizationTokens.generator.new({
            user: binding.accountId,
            // Only Home uses the admitted content scope and the sender proof. Older clients still parse the same public binding.
            extras: { externalActionExecutionAuthorizationV1: binding,
                ...(deploymentReadArtifactIds ? { deploymentReadArtifactIds } : {}),
                ...(signedInArtifactLink ? { signedInArtifactLink } : {}),
                ...(presentOwnMachineSessionInput ? { presentOwnMachineSessionInput: true } : {}),
                ...(homeClaims?.managedPersonStartDigest ? { managedPersonStartDigest: homeClaims.managedPersonStartDigest } : {}),
                ...(homeClaims?.restrictedSpawnPublisherSignInId
                    ? { restrictedSpawnPublisherSignInId: homeClaims.restrictedSpawnPublisherSignInId } : {}),
                ...(requesterSignInId ? { sid: requesterSignInId } : {}) },
        });
        return { v: 1, token: ExternalActionExecutionAuthorizationV1Schema.shape.token.parse(token), binding };
    }

    /** Derive only an exact private phase of the original signed bounded handoff. */
    async deriveExternalActionHandoffAuthorization(
        original: ExternalActionExecutionAuthorizationV1,
        phase: Readonly<{ machineId: string; actionId: string; requestEnvelopeDigest: string }>
            & (Readonly<{ kind: 'continuation'; handoffId: string; holdTarget?: true | undefined;
                /** The presented TARGET capture preflight's verified admission, copied unchanged. */
                workspaceTargetAdmission?: ExternalActionHandoffWorkspaceTargetAdmissionV1 | undefined }>
                | Readonly<{ kind: 'preflight' }>),
    ): Promise<ExternalActionExecutionAuthorizationV1> {
        const refuse = (step: string, code?: ApiTokenOperationError['code']) =>
            refuseExecutionAuthorizationMint(`external_action.handoff.${phase.kind}.${step}`, phase.actionId, code);
        const root = await this.verifyExternalActionExecutionAuthorization(original.token);
        if (!root || !sameStrictJsonValue(root, original.binding) || root.actionId !== 'session.handoff'
            || !root.handoffAdmission || root.handoffContinuation || root.handoffPreflight
            || !hasAdmittedExternalActionHandoffScope(root)
            || (phase.kind === 'preflight' ? phase.actionId !== 'session.handoff'
                : !(phase.actionId.startsWith('session.handoff.') || phase.actionId === 'session.spawn_new'))) {
            throw refuse('root', 'invalid_token');
        }
        const admittedPeer = await inReadSnapshot(async tx => {
            const peer = await readAdmittedExternalActionHandoffPeerInTx(tx, root, phase.machineId);
            if (!peer) return null;
            const effectiveAccessClass = await resolveEffectiveMachineAccessClassInTx(tx,
                { machineId: peer.machine.machineId, actorAccountId: root.accountId });
            return { ...peer, effectiveAccessClass };
        });
        if (!admittedPeer) throw refuse('machine', 'target_unavailable');
        const { machine, installation, effectiveAccessClass } = admittedPeer;
        const { restrictedTarget: _originalAccessClass, sealsRequesterSignIn: _originalSignIn, ...originalBinding } = root;
        const restrictedTarget = readRestrictedTargetForAccountCustody(effectiveAccessClass, machine.accessClass);
        // The TARGET preflight admits the workspace capture; it carries the admission this issuance just decided.
        const workspaceTargetAdmission = phase.kind === 'preflight' && machine.machineId === root.handoffAdmission.targetMachineId
            ? projectExternalActionHandoffWorkspaceTargetAdmission(machine, installation, restrictedTarget ? 'restricted' : 'full')
            : undefined;
        const binding = ExternalActionExecutionAuthorizationBindingV1Schema.parse({ ...originalBinding,
            machineId: machine.machineId, installationId: machine.installationId, custodianAccountId: machine.custodianAccountId,
            ...(restrictedTarget ? { restrictedTarget } : {}),
            admittedMachineRole: machine.role, admittedMachineTeamIds: machine.admittedTeamIds,
            actionId: phase.actionId, target: { kind: 'machine', machineId: machine.machineId },
            requestEnvelopeDigest: phase.requestEnvelopeDigest,
            ...(phase.kind === 'preflight'
                ? { handoffPreflight: { rootRequestId: root.requestId, rootRequestEnvelopeDigest: root.requestEnvelopeDigest,
                    ...(workspaceTargetAdmission ? { workspaceTargetAdmission } : {}) } }
                : { handoffContinuation: { rootRequestId: root.requestId, rootRequestEnvelopeDigest: root.requestEnvelopeDigest,
                    handoffId: phase.handoffId, ...(phase.holdTarget ? { holdTarget: true as const } : {}),
                    ...(phase.workspaceTargetAdmission ? { workspaceTargetAdmission: phase.workspaceTargetAdmission } : {}) } }) });
        if (!hasAdmittedExternalActionHandoffScope(binding)) throw refuse('scope');
        return this.issueExternalActionExecutionAuthorization(binding);
    }

    /** A receiving installation can acquire a carrier for the exact phase Home issued to it. */
    async prepareExternalActionHandoffFiniteCarrier(
        accountId: string,
        claim: ReturnType<typeof HandoffFiniteCarrierClaimV1Schema.parse>,
        options: Readonly<{ ownComputersOnly: boolean }>,
    ) {
        const { machineSignature, ...body } = claim;
        const { authorization } = body;
        const binding = await this.verifyExternalActionExecutionAuthorization(authorization.token);
        if (!binding || !sameStrictJsonValue(binding, authorization.binding)
            || binding.actionId !== SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1
            || !binding.handoffContinuation || binding.handoffPreflight || !binding.handoffAdmission
            || binding.machineId !== binding.handoffAdmission.targetMachineId || binding.custodianAccountId !== accountId
            || (options.ownComputersOnly && binding.accountId !== accountId)
            || !hasAdmittedExternalActionHandoffScope(binding)) return { kind: 'refused' as const };

        const receiver = await db.machine.findFirst({
            where: { id: binding.machineId, accountId, installationId: binding.installationId,
                revokedAt: null, replacedByMachineId: null },
            select: { installationPublicKey: true },
        });
        if (!receiver?.installationPublicKey || !verifyExternalActionMachineRequestV1({
            authorizationToken: authorization.token, effectActionId: binding.actionId,
            target: binding.target, installationId: binding.installationId, requestId: binding.requestId,
            method: 'POST', path: bindExternalActionExecutionAuthorizationHttpPathV1(binding.actionId), body,
            publicKey: receiver.installationPublicKey, signature: machineSignature,
        })) return { kind: 'refused' as const };

        const exporter = await readAdmittedExternalActionHandoffMachineInTx(db, binding, binding.handoffAdmission.sourceMachineId);
        if (!exporter || (options.ownComputersOnly && exporter.custodianAccountId !== accountId)) {
            return { kind: 'unavailable' as const, allowServerRelay: false };
        }
        // The forwarded Socket RPC context is strict: the reader's installation class is not part of it.
        const { kind: _kind, disconnectedDiagnostic: _diagnostic, accessClass: _accessClass, ...admission } = exporter;
        return prepareSessionHandoffFiniteCarrier({ exporter: admission,
            receiver: { machineId: binding.machineId, installationId: binding.installationId, custodianAccountId: accountId },
            sessionId: binding.handoffAdmission.sessionId, handoffId: binding.handoffContinuation.handoffId,
            root: { requestId: binding.handoffContinuation.rootRequestId, requestEnvelopeDigest: binding.handoffContinuation.rootRequestEnvelopeDigest },
            carrierPublicKey: body.carrierPublicKey });
    }

    async prepareOwnedHandoffFiniteCarrier(
        accountId: string,
        accountToken: string,
        claim: ReturnType<typeof OwnedHandoffFiniteCarrierClaimV1Schema.parse>,
    ) {
        const { machineSignature, ...body } = claim;
        const receiver = await db.machine.findFirst({
            where: { id: body.targetMachineId, accountId, installationId: body.targetInstallationId,
                revokedAt: null, replacedByMachineId: null },
            select: { installationPublicKey: true },
        });
        const action = SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1;
        if (!receiver?.installationPublicKey || !verifyExternalActionMachineRequestV1({
            authorizationToken: accountToken, effectActionId: action,
            target: { kind: 'machine', machineId: body.targetMachineId }, installationId: body.targetInstallationId,
            requestId: body.handoffId, method: 'POST', path: bindExternalActionExecutionAuthorizationHttpPathV1(action),
            body, publicKey: receiver.installationPublicKey, signature: machineSignature,
        })) return { kind: 'refused' as const };
        const exporter = await resolveMachineAdmission({ actorAccountId: accountId, machineId: body.sourceMachineId,
            rpcMethod: HANDOFF_RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE, requireOnline: false });
        if (exporter.kind !== 'admitted' || exporter.custodianAccountId !== accountId) {
            return { kind: 'unavailable' as const, allowServerRelay: false };
        }
        const { kind: _kind, disconnectedDiagnostic: _diagnostic, ...admission } = exporter;
        return prepareSessionHandoffFiniteCarrier({ exporter: admission,
            receiver: { machineId: body.targetMachineId, installationId: body.targetInstallationId, custodianAccountId: accountId },
            sessionId: body.sessionId, handoffId: body.handoffId, carrierPublicKey: body.carrierPublicKey });
    }

    async verifyExternalActionExecutionAuthorization(
        token: string,
    ): Promise<ExternalActionExecutionAuthorizationBindingV1 | null> {
        return (await this.verifyExternalActionExecutionAuthorizationClaims(token))?.binding ?? null;
    }

    async verifyExternalActionExecutionAuthorizationClaims(token: string): Promise<Readonly<{
        binding: ExternalActionExecutionAuthorizationBindingV1;
        deploymentReadArtifactIds?: readonly string[];
        requesterSignInId?: string;
        presentOwnMachineSessionInput?: true;
        managedPersonStartDigest?: string;
        restrictedSpawnPublisherSignInId?: string;
        signedInArtifactLink?: true;
    }> | null> {
        if (!this.externalActionExecutionAuthorizationTokens) {
            throw new Error("Auth module not initialized");
        }
        try {
            const verified = await this.externalActionExecutionAuthorizationTokens.verifier.verify(token);
            if (typeof verified !== "object" || verified === null || Array.isArray(verified)) return null;
            const payload = verified as Readonly<Record<string, unknown>>;
            const userCandidate = payload.user ?? payload.userId;
            const extras = this.asTokenExtras(payload.extras);
            const binding = ExternalActionExecutionAuthorizationBindingV1Schema.safeParse(
                extras?.externalActionExecutionAuthorizationV1,
            );
            if (!binding.success || userCandidate !== binding.data.accountId) return null;
            const artifactIds = extras?.deploymentReadArtifactIds;
            if (artifactIds !== undefined && (!Array.isArray(artifactIds)
                || !artifactIds.every((id: unknown): id is string => typeof id === 'string'))) return null;
            const sid = extras?.sid;
            if (sid !== undefined && (typeof sid !== "string" || !sid)) return null;
            const managedPersonStartDigest = extras?.managedPersonStartDigest;
            if (managedPersonStartDigest !== undefined && (typeof managedPersonStartDigest !== 'string' || !managedPersonStartDigest)) return null;
            const restrictedSpawnPublisherSignInId = extras?.restrictedSpawnPublisherSignInId;
            if (restrictedSpawnPublisherSignInId !== undefined
                && (typeof restrictedSpawnPublisherSignInId !== 'string' || !restrictedSpawnPublisherSignInId)) return null;
            return { binding: binding.data, ...(managedPersonStartDigest ? { managedPersonStartDigest } : {}),
                ...(restrictedSpawnPublisherSignInId ? { restrictedSpawnPublisherSignInId } : {}),
                ...(artifactIds ? { deploymentReadArtifactIds: artifactIds } : {}),
                ...(extras?.signedInArtifactLink === true ? { signedInArtifactLink: true as const } : {}),
                ...(extras?.presentOwnMachineSessionInput === true ? { presentOwnMachineSessionInput: true as const } : {}),
                ...(sid ? { requesterSignInId: sid } : {}) };
        } catch {
            return null;
        }
    }

    /**
     * Server-internal Personal Home readiness proof. The transient token string is
     * never returned: this owner mints and verifies one ordinary present-user
     * token using the loaded Home secret, then exposes only typed facts.
     */
    async attestPresentUserTokenRoundTrip(): Promise<Readonly<{
        authenticated: true;
    }>> {
        const account = await db.account.findFirst({
            where: { status: "active" },
            orderBy: { id: "asc" },
            select: { id: true },
        });
        if (!account) {
            throw new Error("Personal Home readiness requires an active Account");
        }
        const token = await this.createToken(account.id, undefined, {
            kind: "account",
            authority: "present_user",
            signIn: { none: "readiness" },
        });
        const verified = await this.verifyToken(token);
        if (
            !verified
            || verified.userId !== account.id
            || verified.authTokenKind !== "account"
            || verified.authority !== "present_user"
            || verified.legacy
        ) {
            throw new Error("Personal Home authentication readiness attestation failed");
        }
        return { authenticated: true };
    }

    /** Account-auth completion uses the same serializable transaction for the
     * epoch read and the sealed-result CAS. The raw token remains transaction-local. */
    async createTokenInTx(
        tx: Tx,
        userId: string,
        extras: unknown | undefined,
        options: CreateTokenOptions,
    ): Promise<string> {
        return (await this.createTokenInternalInTx(tx, userId, extras, options)).token;
    }

    async createKeyChallengeTokenInTx(
        tx: Tx,
        userId: string,
        extras: unknown | undefined,
        options: CreateTokenOptions,
    ): Promise<string> {
        return (await this.createTokenInternalInTx(tx, userId, extras, options, 30 * 24 * 60 * 60)).token;
    }

    async createRefreshableTokenInTx(
        tx: Tx,
        userId: string,
        extras: unknown | undefined,
        options: CreateTokenOptions,
    ): Promise<Readonly<{ token: string; refreshCredential: string }>> {
        const pairingId = typeof options.signIn === "object" && "replaces" in options.signIn
            && !options.signIn.replaces.signInId ? readLegacyPairingId(extras) : undefined;
        if (pairingId && !await isLegacyPairingCurrent(tx, userId, pairingId)) throw new RefreshCredentialBootstrapRefusedError();
        const issued = await this.createTokenInternalInTx(tx, userId, extras, options, 24 * 60 * 60);
        const signInId = issued.signInId;
        if (!signInId) throw new AccountSignInMissingError();
        if (pairingId) {
            const links = await tx.terminalSignInMachine.findMany({ where: { accountId: userId, terminalSignInId: pairingId, endedAt: null }, select: { machineId: true } });
            // Legacy bootstrap issued a fresh sign-in. The source pairing key already
            // makes each Machine unique, so copying these links needs one insert.
            if (links.length > 0) await tx.terminalSignInMachine.createMany({
                data: links.map(({ machineId }) => ({ accountId: userId, terminalSignInId: signInId, machineId })),
            });
        }
        return { token: issued.token, refreshCredential: await issueRefreshCredentialInTx(tx, signInId, issued.refreshContext) };
    }

    /** Preserve legacy revocation and custody while proving exactly one retained installation. */
    async createPredecessorMachineTokenInTx(
        tx: Tx,
        credential: VerifiedAuthToken,
        scope: PredecessorMachineCredentialScopeV1,
    ): Promise<string | null> {
        if (!this.tokens || credential.authTokenKind !== "terminal" || credential.signIn
            || credential.terminalCredential?.machineId || credential.predecessorMachine
            || !credential.legacySignIn || credential.tokenEpoch === undefined) return null;
        const current = await this.isSignedCredentialCurrent(tx, {
            accountId: credential.userId, tokenEpoch: credential.tokenEpoch, legacySignIn: true, predecessorMachine: scope, terminal: { extras: credential.extras },
        });
        if (!current) return null;
        return await this.tokens.generator.new({
            user: credential.userId,
            extras: {
                provenance: AuthTokenProvenanceSchema.parse({
                    v: 1, kind: "terminal", authority: "account_automation",
                }),
                tokenEpoch: credential.tokenEpoch,
                predecessorMachine: scope,
                ...(readLegacyPairingId(credential.extras) ? { session: readLegacyPairingId(credential.extras) } : {}),
            },
        });
    }

    async createRefreshAccessTokenInTx(tx: Tx, userId: string, signInId: string, context: RefreshCredentialMintContext,
        rotatedSignIn?: Readonly<{ id: string; accountId: string; kind: string }>): Promise<string> {
        return (await this.createTokenInternalInTx(tx, userId, context.extras, {
            signIn: { existing: signInId, record: rotatedSignIn }, kind: context.provenance.kind, authority: context.provenance.authority,
            ...(context.provenance.v === 2 ? { authenticationEvidence: context.provenance.evidence } : {}),
        }, 24 * 60 * 60)).token;
    }

    private async createTokenInternalInTx(
        tx: Tx,
        userId: string,
        extras: unknown | undefined,
        options: CreateTokenOptions,
        expiresInSeconds?: number,
    ): Promise<Readonly<{ token: string; signInId?: string; refreshContext: RefreshCredentialMintContext }>> {
        const account = await tx.account.findUnique({
            where: { id: userId },
            select: { tokenEpoch: true, status: true, legacySignInsRevoked: true },
        });
        if (!account) {
            throw new Error("Cannot create auth token for an unknown account");
        }

        assertAccountActive(account.status);
        if (account.legacySignInsRevoked && typeof options.signIn === "object"
            && "replaces" in options.signIn && !options.signIn.replaces.signInId) {
            throw new AccountSignInMissingError();
        }
        return this.createTokenWithEpoch(tx, userId, account.tokenEpoch, extras, options, expiresInSeconds);
    }

    private async createTokenWithEpoch(
        tx: Tx,
        userId: string,
        tokenEpoch: number,
        extras: unknown,
        options: CreateTokenOptions,
        expiresInSeconds?: number,
    ): Promise<Readonly<{ token: string; signInId?: string; refreshContext: RefreshCredentialMintContext }>> {
        if (!this.tokens) {
            throw new Error('Auth module not initialized');
        }

        // Provenance is an explicit mint decision: no endpoint, extras, or
        // token shape may infer or default it. A missing or non-canonical
        // kind/authority pairing fails closed through the protocol owner;
        // API tokens remain exclusively database-minted.
        if (options?.kind === "api_token") {
            throw new Error("API tokens must be minted through createApiToken");
        }
        const provenance = options.authenticationEvidence === undefined
            ? AuthTokenProvenanceSchema.parse({
                v: 1,
                kind: options.kind,
                authority: options.authority,
            })
            : AuthTokenProvenanceV2Schema.parse({
                v: 2,
                kind: options.kind,
                authority: options.authority,
                evidence: options.authenticationEvidence,
            });

        const signIn = options.signIn;
        if (signIn === undefined) throw new Error("A signed credential must declare its sign-in lifecycle");
        const directoryPublisher = options.kind === "community_index_publisher";
        const restrictedMachine = options.kind === "restricted_machine";
        if (restrictedMachine) {
            RestrictedMachineCredentialScopeV1Schema.parse(this.asTokenExtras(extras)?.restrictedMachine);
            if (signIn === "new" || !("existing" in signIn)) throw new AccountSignInMissingError();
        }
        if (directoryPublisher && (signIn === "new" || !("existing" in signIn))) throw new AccountSignInMissingError();
        let sid: string | undefined;
        if (signIn !== "new" && "existing" in signIn) {
            const existing = signIn.existing;
            // A claim may already have loaded this row in the same transaction
            // to classify its enrollment. Reuse it for the ordinary mint check.
            const record = signIn.record !== undefined ? signIn.record : await tx.accountSignIn.findUnique({
                where: { id: existing, accountId: userId, ...(directoryPublisher ? { kind: "account_directory" } : restrictedMachine ? { kind: "terminal" } : {}) },
                select: { id: true, accountId: true, kind: true },
            });
            if (!record || record.id !== existing || record.accountId !== userId
                || directoryPublisher && record.kind !== "account_directory"
                || restrictedMachine && record.kind !== "terminal") {
                throw new AccountSignInMissingError();
            }
            sid = existing;
        } else if (signIn === "new" || "replaces" in signIn) {
            if (options.kind !== "account" && options.kind !== "terminal" && options.kind !== "account_directory") {
                throw new Error("This credential kind cannot own a sign-in");
            }
            if (signIn !== "new" && signIn.replaces.tokenEpoch !== tokenEpoch) throw new AccountSignInMissingError();
            sid = signIn === "new" ? undefined : signIn.replaces.signInId;
            sid ??= await createAccountSignInInTx(tx, {
                accountId: userId,
                kind: options.kind,
                method: signIn === "new" ? options.signInMethod : "upgraded",
                notify: signIn === "new",
            });
        }

        const token = await this.tokens.generator.new({
            user: userId,
            ...(expiresInSeconds === undefined ? {} : { expiresInSeconds }),
            extras: {
                ...this.asTokenExtras(extras),
                // `provenance` is a JWT top-level claim emitted by the token
                // generator, never caller-controlled nested extras.
                provenance,
                tokenEpoch,
                sid,
                predecessorMachine: undefined,
                // Readiness proves signing locally, without issuing a device sign-in.
                readinessProbe: typeof signIn === "object" && "none" in signIn && signIn.none === "readiness"
                    ? true : undefined,
            },
        });
        return { token, ...(sid === undefined ? {} : { signInId: sid }),
            refreshContext: { provenance, extras: this.asTokenExtras(extras) ?? {} } };
    }

    /**
     * Mints an Account API token. Its plaintext bearer is intentionally
     * returned only here; all subsequent API-token operations use summaries.
     */
    async createApiToken(params: CreateApiTokenParams, nowInput: Date = new Date()): Promise<CreatedApiToken> {
        return this.mintApiToken(params, nowInput, params.parentTokenId ? { parentTokenId: params.parentTokenId } : undefined);
    }

    async projectEmbedChildLabelRecipientInTx(tx: Tx, principal: VerifiedApiTokenPrincipal) {
        if (!isApiTokenChildMintRoot(principal)) {
            throw new ApiTokenOperationError("credential_scope_denied");
        }
        const recipients = await readCurrentAccountResourceRecipientsInTx(tx, [principal.accountId]);
        const recipient = recipients.get(principal.accountId)?.recipient;
        if (!recipient) throw new ApiTokenOperationError("api_token_encryption_not_ready");
        return { publicKey: privacyKit.encodeBase64(recipient.publicKey), bindingFingerprint: recipient.bindingFingerprint };
    }

    async createChildApiToken(params: Readonly<{
        principal: VerifiedApiTokenPrincipal;
        tokenId: string; label: PrivateLabelStoredV1; expiresAt: Date; grant: ApiTokenGrantV1;
        requireCreatedByChildTokenId?: string;
        sessionKeys?: AccountApiTokenChildCreateRequestV1["sessionKeys"];
        resolveSessionMachines?: (sessionIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
    }>): Promise<CreatedApiToken> {
        if (!isApiTokenChildMintRoot(params.principal)) throw new ApiTokenOperationError("api_token_child_forbidden");
        return this.mintApiToken({ accountId: params.principal.accountId, tokenId: params.tokenId,
            label: params.label, expiresAt: params.expiresAt, grant: params.grant,
            deploymentAuthentication: { authenticationAuthority: params.principal.authority,
                authenticationEvidence: params.principal.authenticationEvidence },
        }, new Date(), {
            parentTokenId: params.principal.credentialId,
            requireCreatedByChildTokenId: params.requireCreatedByChildTokenId,
            sessionKeys: params.sessionKeys,
            resolveSessionMachines: params.resolveSessionMachines,
        });
    }

    private async mintApiToken(params: CreateApiTokenParams, nowInput: Date, child?: Readonly<{
        parentTokenId: string;
        requireCreatedByChildTokenId?: string;
        sessionKeys?: AccountApiTokenChildCreateRequestV1["sessionKeys"];
        resolveSessionMachines?: (sessionIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
    }>): Promise<CreatedApiToken> {
        const accountId = params.accountId.trim();
        if (!accountId) {
            throw new Error("Cannot create an API token without an account id");
        }
        if ((params.authenticationEvidence?.length ?? 0) > AUTH_TOKEN_AUTHENTICATION_EVIDENCE_MAX_ITEMS) {
            throw new ApiTokenOperationError("credential_authentication_evidence_limit");
        }

        const now = new Date(nowInput.getTime());
        const expiresAt = params.expiresAt == null
            ? null
            : new Date(params.expiresAt.getTime());
        if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt <= now)) {
            throw new InvalidApiTokenExpiryError();
        }

        const encryption = params.encryption
            ? AccountApiTokenCreateEncryptionV1Schema.parse(params.encryption)
            : null;
        let grant = ApiTokenGrantV1Schema.parse(params.grant ?? API_TOKEN_FULL_GRANT_V1);
        // Connect supplies the connection proof and content choice separately from the grant.
        if (hasApiTokenEncryptedContentConsentV1(grant) || grant.oauth?.encryptedContentProof !== undefined
            || (params.oauthDefaultLabel !== undefined || params.oauthEncryptedContentProof !== undefined)
                && (!grant.oauth || child || !params.signedCredential)
            || params.oauthEncryptedContent !== undefined && params.oauthEncryptedContentProof === undefined) {
            throw new ApiTokenOperationError("credential_scope_denied");
        }
        if (grant.oauth && params.oauthEncryptedContentProof) {
            grant = { ...grant, oauth: { ...grant.oauth,
                ...(params.oauthEncryptedContent ? { encryptedContent: params.oauthEncryptedContent } : {}),
                encryptedContentProof: params.oauthEncryptedContentProof } };
        }
        if (readApiTokenGrantAvailabilityV1(grant)) throw new ApiTokenOperationError("credential_scope_denied");
        const answerEnvironmentId = isApiTokenDeploymentVersionAnswerGrantV1(grant) ? grant.targets.environments[0] : undefined;
        if (answerEnvironmentId !== undefined && encryption) throw new ApiTokenOperationError("credential_scope_denied");
        let embedConfig = params.embedConfig === undefined ? null : EmbedConfigV1Schema.parse(params.embedConfig);
        const serverIdentityId = encryption || params.deployment !== undefined ? await getOrCreateServerIdentityId() : null;
        try {
            if (params.deployment && params.deployment.serverId !== serverIdentityId) throw new Error('credential_scope_denied');
            grant = resolveApiTokenDeploymentGrantV1(grant, params.deployment);
        } catch { throw new ApiTokenOperationError('credential_scope_denied'); }
        const tokenId = params.tokenId;
        const secret = randomBytes(API_TOKEN_SECRET_BYTES).toString("base64url");
        const displayPrefix = createApiTokenDisplayPrefix(tokenId);
        const secretDigest = createApiTokenSecretDigest(secret).toString("base64url");
        // Discovery may cross Socket.IO's adapter boundary. Keep it outside the
        // interactive transaction, then revalidate the exact access relationship
        // under the same owner fence as the parent grant and child write.
        const resolvedSessionMachines = grant.targets && child?.resolveSessionMachines
            ? await child.resolveSessionMachines(grant.targets.sessions)
            : new Map<string, string>();
        // Root mints are Account-local: the Account fence precedes every admission
        // read, so they use inTx's ReadCommitted default. Child admission additionally
        // composes parent, Session/Machine access, creator-child, and count predicates
        // that are not all protected by that fence or CAS, so it remains Serializable.
        const transactionOptions = child
            ? { isolationLevel: "Serializable" as const }
            : undefined;
        const created = await inTx(async (tx) => {
            // A child is derived content under its root credential: Account
            // authority changes must still exclude it, while ordinary Session
            // metadata publication must not serialize every frame credential mint.
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, child ? "content" : "exclusive");
            const bindingRefusal = child ? undefined : await readApprovalProfileBindingRefusalInTx(tx, accountId, grant);
            if (bindingRefusal) throw new ApiTokenOperationError(bindingRefusal);
            const admission = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { status: true, encryptionMode: true } });
            assertAccountActive(admission.status);
            if (params.oauthEncryptedContentProof !== undefined && admission.encryptionMode !== "e2ee") {
                throw new ApiTokenOperationError("api_token_encryption_unavailable");
            }
            if (params.signedCredential) {
                const credential = await this.isSignedCredentialCurrent(tx, { accountId, ...params.signedCredential });
                if (!credential) throw new ApiTokenOperationError("credential_scope_denied");
                // Consume current Machine custody under the mint fence. OAuth exchange also reaches this owner.
                // A direct CLI sign-in (terminal, or Account sign-in tied to its Machine) is admitted unbound (its CLI Action approval ran first, r976) or on Full custody.
                const { signIn } = credential;
                const machineBound = hasVerifiedMachineBinding(signIn?.machineId);
                const directMachine = params.signedCredential.directMachineSignIn === true;
                if (directMachine ? !signIn || (machineBound && !hasFullMachineCustody(signIn.machineDriveReach)) : machineBound) {
                    throw new ApiTokenOperationError("present_user_required");
                }
            }
            let label: PrivateLabelStoredV1;
            if (params.oauthDefaultLabel !== undefined) {
                const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(admission);
                if (mode.status !== "ready") throw new ApiTokenOperationError("api_token_encryption_not_ready");
                const generated = await sealGeneratedAccountPrivateLabelInTx(tx, {
                    accountId, mode: mode.mode, binding: accountApiTokenLabelBindingV1(tokenId), value: params.oauthDefaultLabel,
                });
                if (!generated) throw new ApiTokenOperationError("api_token_encryption_not_ready");
                label = generated;
            } else {
                label = requireAdmittedApiTokenLabel(await admitAccountPrivateLabelWriteInTx(tx, {
                    accountId,
                    mode: requireApiTokenLabelMode(admission),
                    stored: params.label,
                }));
            }
            if (child) {
                // A profile write narrows this root under the same shared Account fence, then withdraws its children.
                // Holding the root makes one of the two wait, so no child outlives the rules it was cut from.
                await holdApiTokenRootInTx(tx, child.parentTokenId);
                const parent = await tx.accountApiToken.findFirst({
                    where: { id: child.parentTokenId, accountId, secretDigest: { not: MISSING_API_TOKEN_SECRET_DIGEST } },
                    select: { parentTokenId: true, expiresAt: true, accessGrant: true, embedConfig: true },
                });
                if (!parent || (parent.expiresAt && parent.expiresAt <= now)) throw new ApiTokenOperationError("invalid_token");
                if (!isApiTokenChildMintRoot(parent)) throw new ApiTokenOperationError("api_token_child_forbidden");
                if (!expiresAt || (parent.expiresAt && expiresAt > parent.expiresAt)) throw new ApiTokenOperationError("api_token_child_invalid");
                const parentGrant = readApiTokenGrant(parent.accessGrant);
                let attenuationParent = parentGrant;
                // Pure set attenuation cannot infer Session→Machine membership. Resolve only
                // added Sessions through the same current-publisher owner as live admission.
                if (parentGrant.targets && grant.targets) {
                    const verifiedSessionSet = new Set(parentGrant.targets.sessions);
                    const verifiedSessions = [...parentGrant.targets.sessions];
                    const parentMachineSet = new Set(parentGrant.targets.machines);
                    const candidateBindings: Array<Readonly<{ sessionId: string; machineId: string }>> = [];
                    const seenCandidateSessions = new Set<string>();
                    for (const sessionId of grant.targets.sessions) {
                        if (verifiedSessionSet.has(sessionId) || seenCandidateSessions.has(sessionId)) continue;
                        const machineId = resolvedSessionMachines.get(sessionId);
                        if (!machineId || !parentMachineSet.has(machineId)) {
                            throw new ApiTokenOperationError("api_token_child_invalid");
                        }
                        seenCandidateSessions.add(sessionId);
                        candidateBindings.push({ sessionId, machineId });
                    }
                    if (candidateBindings.length > 0) {
                        const factsByKey = new Map<string, {
                            machine: ReturnType<typeof decodeMachineStoredContent>;
                            session: { accountId: string; originKind: string | null; originRunId: string | null };
                        }>();
                        if (typeof tx.accessKey?.findMany === "function") {
                            for (const chunk of portableQueryChunks({ values: candidateBindings, bindingsPerValue: 2, fixedBindings: 2 })) {
                                const rows = await tx.accessKey.findMany({
                                    where: {
                                        accountId,
                                        OR: chunk.map(({ sessionId, machineId }) => ({ sessionId, machineId })),
                                    },
                                    select: {
                                        sessionId: true,
                                        machineId: true,
                                        machine: { select: withMachineContentSelect(buildMachineAdmissionFactsSelect(accountId)) },
                                        session: { select: { accountId: true, originKind: true, originRunId: true } },
                                    },
                                });
                                for (const row of rows) {
                                    factsByKey.set(`${row.machineId}\u0000${row.sessionId}`, {
                                        machine: decodeMachineStoredContent(row.machine),
                                        session: row.session,
                                    });
                                }
                            }
                            for (const { sessionId, machineId } of candidateBindings) {
                                const currentFacts = factsByKey.get(`${machineId}\u0000${sessionId}`) ?? null;
                                if (!await hasCurrentSessionScopedMachineAccessInTx({ tx, accountId, machineId, sessionId, currentFacts: currentFacts as any })) {
                                    throw new ApiTokenOperationError("api_token_child_invalid");
                                }
                                verifiedSessionSet.add(sessionId);
                                verifiedSessions.push(sessionId);
                            }
                        } else {
                            for (const { sessionId, machineId } of candidateBindings) {
                                if (!await hasCurrentSessionScopedMachineAccessInTx({ tx, accountId, machineId, sessionId })) {
                                    throw new ApiTokenOperationError("api_token_child_invalid");
                                }
                                verifiedSessionSet.add(sessionId);
                                verifiedSessions.push(sessionId);
                            }
                        }
                    }
                    attenuationParent = { ...parentGrant, targets: { ...parentGrant.targets, sessions: verifiedSessions } };
                }
                if (!isApiTokenGrantWithinV1(grant, attenuationParent)) throw new ApiTokenOperationError("api_token_child_invalid");
                if (child.requireCreatedByChildTokenId !== undefined) {
                    const creator = await tx.accountApiToken.findFirst({ where: {
                        id: child.requireCreatedByChildTokenId, accountId, parentTokenId: child.parentTokenId,
                    }, select: { id: true } });
                    if (!creator || !grant.targets || grant.targets.machines.length || !grant.targets.sessions.length) {
                        throw new ApiTokenOperationError("api_token_child_invalid");
                    }
                    const uniqueTargetSessions = [...new Set(grant.targets.sessions)];
                    let count = 0;
                    for (const chunk of portableQueryChunks({ values: uniqueTargetSessions, bindingsPerValue: 1, fixedBindings: 4 })) {
                        count += await tx.session.count({ where: { accountId, id: { in: [...chunk] },
                            createdByApiTokenId: creator.id } });
                    }
                    if (count !== uniqueTargetSessions.length) throw new ApiTokenOperationError("api_token_child_invalid");
                }
                embedConfig = readApiTokenEmbedConfig(parent.embedConfig);
                // An Embed's child gets its Session key through the frame.
                if (child.sessionKeys?.some(({ sessionId }) => embedConfig !== null || !grant.targets?.sessions.includes(sessionId))) {
                    throw new ApiTokenOperationError("api_token_child_invalid");
                }
            }
            if (encryption) {
                if (child) throw new ApiTokenOperationError("api_token_child_invalid");
                if (!admitsApiTokenEncryptionAccess(encryption.access, grant, embedConfig)) {
                    throw new ApiTokenOperationError("credential_scope_denied");
                }
                if (encryption.access.v === 3 && !matchesApiTokenRecipientBinding(encryption.access.embedSessionRecipientBinding, {
                    serverIdentityId: encryption.access.serverIdentityId, accountId, tokenId, grant, expiresAt, embedConfig,
                    recipientPublicKey: encryption.access.embedSessionRecipientPublicKey,
                })) {
                    throw new ApiTokenOperationError(EMBED_SESSION_BINDING_REQUIRED_ERROR);
                }
                const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: {
                    publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true,
                } });
                if (!serverIdentityId || !await matchesApiTokenEncryptionBinding(tx, accountId, account, encryption.access, serverIdentityId)) {
                    throw new ApiTokenOperationError("api_token_encryption_not_ready");
                }
            }
            const authenticationEvidence = await resolveCurrentAuthenticationEvidenceInTx(tx, {
                env: process.env,
                accountId,
                evidence: params.authenticationEvidence,
            });
            if (params.authenticationEvidence !== undefined && authenticationEvidence.length === 0) {
                throw new ApiTokenOperationError("credential_authentication_evidence_unavailable");
            }
            const authenticationEvidenceSnapshot = authenticationEvidence.length > 0
                ? AuthTokenAuthenticationEvidenceSnapshotV1Schema.parse({ v: 1, evidence: authenticationEvidence })
                : null;
            if (answerEnvironmentId !== undefined) {
                const homeId = await readCurrentServerIdentityId(process.env, tx);
                if (!homeId) throw new ApiTokenOperationError("credential_scope_denied");
                const { loadDeploymentEnvironmentInTx } = await import("@/app/deployments/deploymentEnvironmentService");
                const { canDeployDeploymentEnvironment } = await import("@/app/deployments/deploymentAdmission");
                const keyAccess = await loadDeploymentEnvironmentInTx(tx, accountId, homeId, answerEnvironmentId, {
                    authenticationAuthority: "account_automation",
                    authenticationEvidence: authenticationEvidenceSnapshot?.evidence,
                });
                if (!keyAccess.ok || !canDeployDeploymentEnvironment(keyAccess.admission, keyAccess.row)) {
                    const callerAccess = await loadDeploymentEnvironmentInTx(
                        tx, accountId, homeId, answerEnvironmentId, params.deploymentAuthentication,
                    );
                    throw new ApiTokenOperationError(callerAccess.ok && canDeployDeploymentEnvironment(callerAccess.admission, callerAccess.row)
                        ? "team_authentication_required"
                        : "credential_scope_denied");
                }
            }
            const row = await tx.accountApiToken.create({
                data: {
                    id: tokenId,
                    accountId,
                    displayPrefix,
                    secretDigest,
                    label: serializePrivateLabelStoredV1(label),
                    createdAt: now,
                    expiresAt,
                    accessGrant: grant,
                    ...(child ? { parentTokenId: child.parentTokenId } : {}),
                    ...(!child && embedConfig ? { embedConfig } : {}),
                    ...(encryption ? { encryptionAccess: encryption.access } : {}),
                    ...(authenticationEvidenceSnapshot ? { authenticationEvidence: authenticationEvidenceSnapshot } : {}),
                },
                select: {
                    id: true,
                    label: true,
                    displayPrefix: true,
                    createdAt: true,
                    expiresAt: true,
                    authenticationEvidence: true,
                },
            });
            for (const { sessionId, encryptedDataKey } of child?.sessionKeys ?? []) {
                await writeSessionEmbedRecipientEnvelopeInTx(tx, { sessionId, embedTokenId: tokenId, encryptedDataKey: privacyKit.decodeBase64(encryptedDataKey) });
            }
            if (!child) await markApiTokensChangedInTx(tx, accountId);
            return {
                row,
                label: projectPrivateLabelForRecipientV1({ stored: label, recipientAccountId: accountId }),
            };
        }, transactionOptions).catch((error: unknown) => {
            if (isPrismaErrorCode(error, "P2002")) throw new ApiTokenOperationError("api_token_id_conflict");
            throw error;
        });

        const embedSessionRecipient = projectEmbedSessionRecipient(encryption?.access);
        return {
            tokenId: created.row.id,
            token: createApiTokenBearer(tokenId, secret),
            label: created.label,
            ...(grant.oauth?.labelSource === undefined ? {} : { labelSource: grant.oauth.labelSource }),
            displayPrefix: created.row.displayPrefix,
            createdAt: created.row.createdAt,
            expiresAt: created.row.expiresAt,
            hasEncryptionAccess: encryption !== null,
            hasUnattendedTeamAccess: parseAuthenticationEvidenceSnapshot(created.row.authenticationEvidence) !== null,
            grant,
            parentTokenId: child?.parentTokenId ?? null,
            activeChildCount: 0,
            embedConfig,
            ...(embedSessionRecipient ? { embedSessionRecipient } : {}),
        };
    }

    /** Summaries deliberately omit the bearer secret and its stored digest. */
    async listApiTokens(accountId: string, options: AccountApiTokensListActionInputV1 = {}): Promise<readonly ApiTokenSummary[]> {
        const ownerAccountId = accountId.trim();
        const select = selectApiTokenSummary(new Date());
        const list = (where: Prisma.AccountApiTokenWhereInput) => db.accountApiToken.findMany({
            where: { ...where, accountId: ownerAccountId }, orderBy: { createdAt: 'desc' }, select,
        });
        const [owner, rows] = await Promise.all([
            db.account.findUnique({ where: { id: ownerAccountId }, select: { encryptionMode: true } }),
            list({ ...(options.includeChildren ? {} : { parentTokenId: null }),
                ...(options.tokenId === undefined ? {} : { id: options.tokenId }) }),
        ]);
        if (!owner) return [];
        const mode = requireApiTokenLabelMode(owner);
        return rows.map(row => projectApiTokenSummary(row, ownerAccountId, mode));
    }

    async updateApiToken(params: Readonly<{
        accountId: string; tokenId: string; label?: PrivateLabelStoredV1; grant?: ApiTokenGrantV1; embedConfig?: EmbedConfigV1 | null;
        profileUpdate?: AccountApiTokenApprovalProfileUpdateV1;
        /** The person's Manage choice for an OAuth connection: give or withdraw the encrypted-content consent. */
        oauthEncryptedContent?: 'via_home' | null;
        /** The person's proof of the resulting connection rules. */
        oauthEncryptedContentProof?: string;
        embedSessionRecipientBinding?: string | null;
        authenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
        deployment?: AccountApiTokenDeploymentInputV1 | null;
    }>): Promise<Readonly<{ apiToken: ApiTokenSummary; revokedTokenIds: readonly string[]; grantChanged: boolean; embedConfigChanged: boolean;
        authenticationEvidenceChanged: boolean }>> {
        if ((params.authenticationEvidence?.length ?? 0) > AUTH_TOKEN_AUTHENTICATION_EVIDENCE_MAX_ITEMS) {
            throw new ApiTokenOperationError("credential_authentication_evidence_limit");
        }
        const serverIdentityId = params.deployment !== undefined ? await getOrCreateServerIdentityId() : '';
        return await inTx(async (tx) => {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, params.accountId, "exclusive");
            // A person may renew a child's own evidence without editing its attenuated grant or configuration.
            const evidenceOnly = params.authenticationEvidence !== undefined && params.label === undefined
                && params.grant === undefined && params.profileUpdate === undefined && params.embedConfig === undefined && params.deployment === undefined
                && params.oauthEncryptedContent === undefined && params.oauthEncryptedContentProof === undefined;
            const row = await tx.accountApiToken.findFirst({ where: { id: params.tokenId, accountId: params.accountId,
                ...(evidenceOnly ? {} : { parentTokenId: null }) },
                select: { accessGrant: true, embedConfig: true, authenticationEvidence: true, encryptionAccess: true, expiresAt: true,
                    Account: { select: { encryptionMode: true } } } });
            if (!row) throw new ApiTokenOperationError("invalid_token");
            const mode = requireApiTokenLabelMode(row.Account);
            if ((params.oauthEncryptedContent === 'via_home' || params.oauthEncryptedContentProof !== undefined)
                && row.Account.encryptionMode !== 'e2ee') {
                throw new ApiTokenOperationError('api_token_encryption_unavailable');
            }
            const label = params.label === undefined ? undefined : requireAdmittedApiTokenLabel(
                await admitAccountPrivateLabelWriteInTx(tx, {
                    accountId: params.accountId,
                    mode,
                    stored: params.label,
                }),
            );
            const authenticationEvidence = params.authenticationEvidence === undefined ? undefined
                : await resolveCurrentAuthenticationEvidenceInTx(tx, {
                    env: process.env, accountId: params.accountId, evidence: params.authenticationEvidence,
                });
            if (authenticationEvidence !== undefined && authenticationEvidence.length === 0) {
                throw new ApiTokenOperationError("credential_authentication_evidence_unavailable");
            }
            const authenticationEvidenceSnapshot = authenticationEvidence === undefined ? undefined
                : AuthTokenAuthenticationEvidenceSnapshotV1Schema.parse({ v: 1, evidence: authenticationEvidence });
            const authenticationEvidenceChanged = authenticationEvidenceSnapshot !== undefined
                && !isDeepStrictEqual(authenticationEvidenceSnapshot, parseAuthenticationEvidenceSnapshot(row.authenticationEvidence));
            const storedGrant = readApiTokenGrant(row.accessGrant);
            let grant: ApiTokenGrantV1 | undefined;
            const { profileUpdate } = params;
            let requestedGrant = params.grant;
            if (profileUpdate !== undefined) {
                if (profileUpdate.kind === 'retry' && storedGrant.approvalProfile?.profileId !== profileUpdate.binding.profileId) {
                    throw new ApiTokenOperationError('approval_profile_changed');
                }
                requestedGrant = applyApiTokenApprovalProfileUpdateV1(params.oauthEncryptedContentProof === undefined
                    ? storedGrant : readRemoteAssistantProfileProofBaseV2(storedGrant), profileUpdate);
            }
            if (requestedGrant !== undefined) {
                const parsed = ApiTokenGrantV1Schema.safeParse(requestedGrant);
                if (!parsed.success) throw new ApiTokenOperationError('credential_scope_denied');
                const { oauth: incomingOAuth, approvalProfileUpdating: incomingUpdating, approvalProfileUnavailable: incomingUnavailable,
                    ...choice } = parsed.data;
                if (!profileUpdate && incomingOAuth && !isDeepStrictEqual(incomingOAuth, storedGrant.oauth)) {
                    throw new ApiTokenOperationError('credential_scope_denied');
                }
                const oauth = profileUpdate ? incomingOAuth : storedGrant.oauth;
                grant = { ...choice, ...(oauth ? { oauth } : {}) };
                const bindingRefusal = await readApprovalProfileBindingRefusalInTx(tx, params.accountId, grant);
                if (bindingRefusal || incomingUpdating || incomingUnavailable) {
                    // Editing other access may keep a profile's existing rules and its stopped state.
                    const { approvalProfile, actions, actionPolicy, approvalProfileUpdating, approvalProfileUnavailable } = storedGrant;
                    const keepsProfile = isDeepStrictEqual(
                        [choice.approvalProfile, choice.actions, choice.actionPolicy, incomingUpdating, incomingUnavailable],
                        [approvalProfile, actions, actionPolicy, approvalProfileUpdating, approvalProfileUnavailable],
                    );
                    if (bindingRefusal && !keepsProfile) throw new ApiTokenOperationError(bindingRefusal);
                    if (keepsProfile && (bindingRefusal || storedGrant.oauth)) {
                        grant = { ...grant, ...(approvalProfileUpdating ? { approvalProfileUpdating } : {}),
                            ...(approvalProfileUnavailable ? { approvalProfileUnavailable } : {}) };
                    }
                }
            }
            // The Account owner can withdraw consent without proving a new grant.
            const withdrawWithoutProof = row.Account.encryptionMode === 'e2ee'
                && params.oauthEncryptedContent === null && params.oauthEncryptedContentProof === undefined
                && params.grant === undefined && profileUpdate === undefined && params.deployment === undefined;
            if (params.oauthEncryptedContent !== undefined || params.oauthEncryptedContentProof !== undefined) {
                if (!storedGrant.oauth || (row.Account.encryptionMode === 'e2ee' && params.oauthEncryptedContentProof === undefined
                    && !withdrawWithoutProof)) {
                    throw new ApiTokenOperationError('credential_scope_denied');
                }
                const { encryptedContent, encryptedContentProof, profileProofRules, ...oauth } = storedGrant.oauth;
                const consent = params.oauthEncryptedContent === undefined ? encryptedContent : params.oauthEncryptedContent;
                const proof = withdrawWithoutProof ? undefined : params.oauthEncryptedContentProof ?? encryptedContentProof;
                grant = { ...(grant ?? storedGrant), oauth: { ...oauth,
                    ...(consent ? { encryptedContent: consent } : {}),
                    ...(proof ? { encryptedContentProof: proof } : {}),
                    ...(!withdrawWithoutProof && params.oauthEncryptedContentProof === undefined && profileProofRules ? { profileProofRules } : {}) } };
            }
            try {
                if (params.deployment !== undefined) {
                    if (params.deployment && params.deployment.serverId !== serverIdentityId) throw new Error('credential_scope_denied');
                    grant = resolveApiTokenDeploymentGrantV1(grant ?? storedGrant, params.deployment);
                }
            } catch { throw new ApiTokenOperationError('credential_scope_denied'); }
            const grantChanged = grant !== undefined && !isDeepStrictEqual(grant, storedGrant);
            // Minting is the admission boundary for the fixed, bearer-only Environment key.
            if (grant && grantChanged && (isApiTokenDeploymentVersionAnswerGrantV1(storedGrant)
                || isApiTokenDeploymentVersionAnswerGrantV1(grant))) {
                throw new ApiTokenOperationError("credential_scope_denied");
            }
            if (grant && grantChanged && storedGrant.oauth && row.Account.encryptionMode === 'e2ee' && !withdrawWithoutProof
                && !isSameRemoteAssistantGrantV2(storedGrant, grant)
                && (params.oauthEncryptedContentProof === undefined
                    || params.oauthEncryptedContentProof === storedGrant.oauth.encryptedContentProof)) {
                throw new ApiTokenOperationError('credential_scope_denied');
            }
            // An older Embed's proof names the targets, a statement every rule, so changing those needs a new one.
            // This Home can't check it. A saved profile's new rules arrive without one, and the token then waits for its owner.
            const storedAccess = AccountApiTokenEncryptionAccessSchema.safeParse(row.encryptionAccess);
            const recipientAccess = storedAccess.success && storedAccess.data.v === 3 ? storedAccess.data : null;
            const storedEmbedConfig = readApiTokenEmbedConfig(row.embedConfig);
            const provesChange = grant !== undefined && (readUnverifiedEmbedSessionRecipientBindingV2(recipientAccess?.embedSessionRecipientBinding)
                ? grantChanged && profileUpdate === undefined : !isDeepStrictEqual(grant.targets, storedGrant.targets));
            const binding = params.embedSessionRecipientBinding;
            if (binding === undefined ? recipientAccess?.embedSessionRecipientBinding !== undefined && provesChange
                : recipientAccess === null || (binding !== null && !matchesApiTokenRecipientBinding(binding, {
                    serverIdentityId: recipientAccess.serverIdentityId, accountId: params.accountId, tokenId: params.tokenId,
                    recipientPublicKey: recipientAccess.embedSessionRecipientPublicKey, grant: grant ?? storedGrant,
                    expiresAt: row.expiresAt, embedConfig: storedEmbedConfig,
                }))) {
                throw new ApiTokenOperationError(EMBED_SESSION_BINDING_REQUIRED_ERROR);
            }
            // Renaming an OAuth connection updates provenance without changing authority.
            const oauth = (grant ?? storedGrant).oauth;
            if (label !== undefined && oauth && oauth.labelSource !== 'person') {
                grant = { ...(grant ?? storedGrant), oauth: { ...oauth, labelSource: 'person' } };
            }
            const embedConfig = params.embedConfig === undefined ? undefined
                : params.embedConfig === null ? null : EmbedConfigV1Schema.parse(params.embedConfig);
            const embedConfigChanged = embedConfig !== undefined && !isDeepStrictEqual(embedConfig, readApiTokenEmbedConfig(row.embedConfig));
            // Changes to the parent consent or label leave child authority intact.
            const childGrantChanged = grant !== undefined
                && !isDeepStrictEqual(projectChildApiTokenAuthority(grant), projectChildApiTokenAuthority(storedGrant));
            // The children of an Embed's token are its visitors. Without the Embed they would count as the owner.
            const endsChildren = childGrantChanged || (embedConfig === null && row.embedConfig !== null);
            const children = endsChildren ? await tx.accountApiToken.findMany({ where: { parentTokenId: params.tokenId }, select: { id: true } }) : [];
            if (endsChildren) await tx.accountApiToken.deleteMany({ where: { parentTokenId: params.tokenId } });
            const updated = await tx.accountApiToken.update({ where: { id: params.tokenId }, data: {
                ...(authenticationEvidenceSnapshot === undefined ? {} : {
                    authenticationEvidence: authenticationEvidenceSnapshot,
                }),
                ...(label !== undefined ? { label: serializePrivateLabelStoredV1(label) } : {}),
                ...(grant !== undefined ? { accessGrant: grant } : {}),
                ...(params.embedSessionRecipientBinding !== undefined ? { encryptionAccess: {
                    ...AccountApiTokenEncryptionAccessSchema.parse(row.encryptionAccess),
                    embedSessionRecipientBinding: params.embedSessionRecipientBinding ?? undefined,
                } } : {}),
                ...(embedConfig !== undefined ? { embedConfig: embedConfig === null
                    ? getActivePrismaRuntime().DbNull : embedConfig } : {}),
            }, select: selectApiTokenSummary(new Date()) });
            await markApiTokensChangedInTx(tx, params.accountId);
            return { grantChanged, embedConfigChanged, authenticationEvidenceChanged, revokedTokenIds: children.map((child) => child.id),
                apiToken: projectApiTokenSummary(updated, params.accountId, mode) };
        });
    }

    /** Apply a saved profile in one write to the waiting keys whose required proofs are ready. */
    async reapplyApprovalProfileToApiTokens(params: Readonly<{
        accountId: string;
    }> & AccountApiTokensReapplyProfileHttpInputV1): Promise<Readonly<{ tokenIds: readonly string[] }>> {
        const { accountId, profileUpdate } = params;
        const proofs = new Map(params.proofs?.map(proof => [proof.tokenId, proof]));
        return await inTx(async (tx) => {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "exclusive");
            const refusal = await readApprovalProfileBindingRefusalInTx(tx, accountId, applyApiTokenApprovalProfileUpdateV1(API_TOKEN_FULL_GRANT_V1, profileUpdate));
            if (refusal) throw new ApiTokenOperationError(refusal);
            const stopped = await tx.accountApiToken.findMany({
                where: { accountId, parentTokenId: null, ...updatingApprovalProfileGrant(profileUpdate.binding.profileId) },
                select: { id: true, accessGrant: true, encryptionAccess: true, expiresAt: true, embedConfig: true },
            });
            const updated: { id: string; grant: ApiTokenGrantV1 }[] = [];
            for (const row of stopped) {
                const previous = readApiTokenGrant(row.accessGrant);
                const proof = proofs.get(row.id);
                const replaced = proof?.oauthEncryptedContentProof;
                // Keep the previous proof input available for Retry until its owner can renew it.
                const access = AccountApiTokenEncryptionAccessSchema.safeParse(row.encryptionAccess);
                const recipient = access.success && access.data.v === 3 ? access.data : null;
                if ((previous.oauth?.encryptedContentProof && !replaced)
                    || (readUnverifiedEmbedSessionRecipientBindingV2(recipient?.embedSessionRecipientBinding)
                        && !proof?.embedSessionRecipientBinding)) continue;
                if (replaced && (!previous.oauth?.encryptedContentProof || replaced === previous.oauth.encryptedContentProof)) {
                    throw new ApiTokenOperationError('credential_scope_denied');
                }
                const grant = applyApiTokenApprovalProfileUpdateV1(replaced ? readRemoteAssistantProfileProofBaseV2(previous) : previous, profileUpdate);
                if (replaced && grant.oauth) grant.oauth = { ...grant.oauth, encryptedContentProof: replaced };
                const parsed = ApiTokenGrantV1Schema.safeParse(grant);
                if (!parsed.success) throw new ApiTokenOperationError('credential_scope_denied');
                const binding = proof?.embedSessionRecipientBinding;
                if (binding) {
                    if (!recipient || !matchesApiTokenRecipientBinding(binding, {
                        serverIdentityId: recipient.serverIdentityId, accountId, tokenId: row.id,
                        recipientPublicKey: recipient.embedSessionRecipientPublicKey, grant: parsed.data,
                        expiresAt: row.expiresAt, embedConfig: readApiTokenEmbedConfig(row.embedConfig),
                    })) throw new ApiTokenOperationError(EMBED_SESSION_BINDING_REQUIRED_ERROR);
                    await tx.accountApiToken.update({ where: { id: row.id }, data: {
                        encryptionAccess: { ...recipient, embedSessionRecipientBinding: binding },
                    } });
                }
                updated.push({ id: row.id, grant: parsed.data });
            }
            if (updated.length === 0) return { tokenIds: [] };
            await writeApiTokenGrantsInTx(tx, updated);
            const tokenIds = updated.map(row => row.id);
            // A key on its old rules could still hand out embeds after the save withdrew the earlier ones.
            await withdrawChildApiTokensInTx(tx, tokenIds);
            await markApiTokensChangedInTx(tx, accountId);
            return { tokenIds };
        });
    }

    /** Return the live bindings and authoritative grants for the Account's Embed parents and limited tokens. */
    async readApiTokenEmbedParentRecipientsInTx(tx: Tx, input: Readonly<{
        accountId: string;
        serverIdentityId: string;
        tokenId?: string;
        fromTokenId?: string;
    }>): Promise<ReadonlyMap<string, ApiTokenEmbedRootRecipient>> {
        const rows = await tx.accountApiToken.findMany({
            where: { accountId: input.accountId, parentTokenId: null,
                encryptionAccess: { not: getActivePrismaRuntime().DbNull },
                ...(input.tokenId ? { id: input.tokenId } : input.fromTokenId ? { id: { gte: input.fromTokenId } } : {}),
                OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
            orderBy: { id: 'asc' },
            select: { id: true, encryptionAccess: true, embedConfig: true, accessGrant: true, Account: { select: {
                status: true, encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true,
            } } },
        });
        const parents = new Map<string, ApiTokenEmbedRootRecipient>();
        const account = rows[0]?.Account;
        if (!account || !isActiveHomeAccountStatus(account.status)) return parents;
        const contentPublicKey = readApiTokenAccountContentBinding(account);
        if (!contentPublicKey) return parents;
        for (const row of rows) {
            const embedConfig = readApiTokenEmbedConfig(row.embedConfig);
            const grant = StoredApiTokenGrantV1Schema.safeParse(row.accessGrant);
            const access = AccountApiTokenEncryptionAccessSchema.safeParse(row.encryptionAccess);
            // An Embed without the owner's proof isn't waiting for a key.
            if (!grant.success || !access.success || access.data.v !== 3 || !access.data.embedSessionRecipientBinding
                || !admitsApiTokenEncryptionAccess(access.data, grant.data, embedConfig)
                || !matchesApiTokenClassicalEncryptionBinding(contentPublicKey, access.data, input.serverIdentityId)) continue;
            parents.set(row.id, { grant: grant.data, recipientPublicKey: access.data.embedSessionRecipientPublicKey,
                binding: access.data.embedSessionRecipientBinding, limitedToken: embedConfig === null });
        }
        return parents;
    }

    /** The parent binding can only receive Session keys within its admitted grant. */
    async readApiTokenEmbedParentRecipientInTx(tx: Tx, input: Readonly<{
        accountId: string; tokenId: string; serverIdentityId: string;
    }>): Promise<ApiTokenEmbedParentRecipient | null> {
        const own = (await this.readApiTokenEmbedParentRecipientsInTx(tx, input)).get(input.tokenId);
        if (own) return own;
        const child = await tx.accountApiToken.findFirst({
            where: { id: input.tokenId, accountId: input.accountId, parentTokenId: { not: null }, expiresAt: { gt: new Date() } },
            select: { parentTokenId: true, accessGrant: true },
        });
        const maker = child?.parentTokenId
            ? (await this.readApiTokenEmbedParentRecipientsInTx(tx, { ...input, tokenId: child.parentTokenId })).get(child.parentTokenId) : undefined;
        return child && maker?.limitedToken
            ? { ...maker, grant: readApiTokenGrant(child.accessGrant), recipientPublicKey: null } : null;
    }

    /** Selects only the credential authenticated by the request; never admits or repairs keys. */
    async getApiTokenEncryptionAccess(principal: VerifiedApiTokenPrincipal): Promise<AccountApiTokenEncryptionAccessResponseV1> {
        const serverIdentityId = await getOrCreateServerIdentityId();
        return await inReadSnapshot(async (tx) => {
            const row = await tx.accountApiToken.findFirst({
                where: { id: principal.credentialId, accountId: principal.accountId },
                select: { parentTokenId: true, encryptionAccess: true, accessGrant: true, embedConfig: true, expiresAt: true, Account: { select: {
                    status: true, publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true,
                } } },
            });
            if (!row || !isActiveHomeAccountStatus(row.Account.status) || (row.expiresAt && row.expiresAt <= new Date())) throw new ApiTokenOperationError("invalid_token");
            if (row.parentTokenId !== null) {
                // A token made by another one proves itself with its maker's statement and with what the maker signed.
                const maker = await this.readApiTokenEmbedParentRecipientInTx(tx, { accountId: principal.accountId, tokenId: row.parentTokenId, serverIdentityId });
                const contentPublicKey = readApiTokenAccountContentBinding(row.Account);
                if (!maker?.recipientPublicKey || !contentPublicKey) throw new ApiTokenOperationError("api_token_encryption_unavailable");
                return { v: 1 as const, accountId: principal.accountId, tokenId: row.parentTokenId, encryptionAccess: { v: 3 as const, serverIdentityId,
                    contentPublicKey, embedSessionRecipientPublicKey: maker.recipientPublicKey, embedSessionRecipientBinding: maker.binding } };
            }
            if (row.encryptionAccess == null) throw new ApiTokenOperationError("api_token_encryption_unavailable");
            const parsed = AccountApiTokenEncryptionAccessSchema.safeParse(row.encryptionAccess);
            if (parsed.success && !admitsApiTokenEncryptionAccess(
                parsed.data, readApiTokenGrant(row.accessGrant), readApiTokenEmbedConfig(row.embedConfig),
            )) {
                throw new ApiTokenOperationError("api_token_encryption_unavailable");
            }
            if (!parsed.success || !await matchesApiTokenEncryptionBinding(tx, principal.accountId, row.Account, parsed.data, serverIdentityId)) {
                throw new ApiTokenOperationError("api_token_encryption_stale");
            }
            return { v: 1 as const, accountId: principal.accountId, tokenId: principal.credentialId, encryptionAccess: parsed.data };
        });
    }

    /** Revocation is deletion: the next verification cannot find this selector. */
    async revokeApiToken(params: Readonly<{ accountId: string; tokenId: string; parentTokenId?: string }>): Promise<ApiTokenRevocation> {
        return inTx(async (tx) => {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, params.accountId, "exclusive");
            const where = { id: params.tokenId, accountId: params.accountId.trim(),
                ...(params.parentTokenId !== undefined ? { parentTokenId: params.parentTokenId } : {}) };
            const row = await tx.accountApiToken.findFirst({ where, select: { id: true, parentTokenId: true, children: { select: { id: true } } } });
            if (!row) return { revoked: false, revokedTokenIds: [] };
            await tx.accountApiToken.deleteMany({ where });
            // An embed's own short-lived keys come and go without a list changing.
            if (row.parentTokenId === null) await markApiTokensChangedInTx(tx, params.accountId);
            return { revoked: true, revokedTokenIds: [row.id, ...row.children.map((child) => child.id)] };
        });
    }

    async revokeChildApiToken(principal: VerifiedApiTokenPrincipal, tokenId: string): Promise<ApiTokenRevocation> {
        if (principal.parentTokenId !== null) throw new ApiTokenOperationError("api_token_child_forbidden");
        return this.revokeApiToken({ accountId: principal.accountId, tokenId, parentTokenId: principal.credentialId });
    }

    /** Used by the present-user Action after its caller policy is registered. */
    async revokeAllApiTokens(accountId: string): Promise<ApiTokenRevokeAllResult> {
        return inTx((tx) => this.revokeAllApiTokensInTx(tx, accountId));
    }

    /** Retires PAT authority in the caller's Account transition. */
    async revokeAllApiTokensInTx(tx: Tx, accountId: string, options?: { preserveEmbedSetup: true }): Promise<ApiTokenRevokeAllResult> {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "exclusive");
        const owner = { accountId: accountId.trim() };
        const rows = await tx.accountApiToken.findMany({ where: owner, select: { id: true } });
        if (options?.preserveEmbedSetup && rows.length > 0) {
            const { AnyNull, DbNull } = getActivePrismaRuntime();
            // Root Embed rows also hold the person's settings. Child credentials and Session key delivery are retired.
            await tx.accountApiToken.deleteMany({ where: { ...owner, OR: [
                { parentTokenId: { not: null } }, { embedConfig: { equals: AnyNull } },
            ] } });
            await tx.sessionEmbedDataKeyEnvelope.deleteMany({ where: { token: owner } });
            await tx.accountApiToken.updateMany({ where: owner, data: {
                secretDigest: MISSING_API_TOKEN_SECRET_DIGEST, encryptionAccess: DbNull, authenticationEvidence: DbNull,
            } });
        } else {
            await tx.accountApiToken.deleteMany({ where: owner });
        }
        if (rows.length > 0) await markApiTokensChangedInTx(tx, owner.accountId);
        return { revokedCount: rows.length, revokedTokenIds: rows.map((row) => row.id) };
    }

    /**
     * Verifies a current signed credential (or a PAT). Signed credentials must
     * carry a supported closed provenance version (evidence-free V1 or
     * evidence-bearing V2); pre-marker credentials are intentionally not
     * accepted on this canonical route-auth path.
     */
    async verifyToken(token: string): Promise<VerifiedAuthToken | null> {
        const result = await this.verifyTokenInternal(token, { provenance: "current" });
        return isRejectedRestrictedCredential(result) ? null : result;
    }

    /**
     * Bounded compatibility reader for pre-marker ordinary Home credentials.
     * This is an explicit migration seam: it never admits PATs, Directory
     * credentials, or malformed/future markers and must not be used by generic
     * route admission.
     */
    async verifyLegacyHomeToken(token: string): Promise<VerifiedAuthToken | null> {
        const verified = await this.verifyTokenInternal(token, { provenance: "legacy" });
        if (
            isRejectedRestrictedCredential(verified)
            || !verified
            || !verified.legacy
            || (verified.authTokenKind !== "account" && verified.authTokenKind !== "terminal")
        ) {
            return null;
        }
        return verified;
    }

    /** Route/socket compatibility boundary for current and pre-marker ordinary Home tokens. */
    async verifyTokenForRoute(token: string): Promise<VerifiedAuthToken | null> {
        const disposition = await this.verifyTokenDisposition(token, { allowLegacyHome: true });
        return disposition.status === "verified" ? disposition.credential : null;
    }

    /** Expired account bearers may only identify a still-current sign-in during
     * a freshly signed key challenge. They never authorize ordinary requests. */
    async verifyExpiredAccountTokenForKeyChallengeReplacement(token: string): Promise<VerifiedAuthToken | null> {
        const verified = await this.verifyTokenInternal(token, { provenance: "current", allowExpired: true });
        return verified && !isRejectedRestrictedCredential(verified)
            && verified.authTokenKind === "account" && verified.signIn?.id ? verified : null;
    }

    /**
     * After a Home got new signing keys it can't verify the bearers it issued before. For somebody who
     * has just proved the Account key, such a bearer may name a sign-in this Home still keeps. An ended
     * one is no longer kept, so it stays ended. The claims themselves are unverified and grant nothing.
     */
    async readKeptSignInOfUnverifiableBearer(token: string, accountId: string): Promise<{ signInId: string; tokenEpoch: number } | null> {
        if (!this.tokens) throw new Error('Auth module not initialized');
        if (isApiTokenCandidate(token) || await this.tokens.verifier.verify(token, { allowExpired: true })) return null;
        let claims: DecodedAuthToken | null;
        try {
            const { sub, ...extras } = decodeJwt(token);
            claims = this.decodeAuthToken({ user: sub, extras }, { allowLegacyHome: false });
        } catch {
            return null;
        }
        if (!claims?.signInId || claims.userId !== accountId || claims.provenance.kind !== "account") return null;
        const kept = await db.accountSignIn.findUnique({ where: { id: claims.signInId, accountId, kind: "account" }, select: { id: true } });
        return kept ? { signInId: kept.id, tokenEpoch: claims.tokenEpoch } : null;
    }

    /**
     * Canonical request-boundary disposition. A cryptographically verified
     * restricted Runner credential remains distinguishable after its database
     * currentness is revoked, while malformed and arbitrary bearers stay
     * indistinguishable from other invalid credentials.
     */
    async verifyTokenDisposition(
        token: string,
        options: Readonly<{ allowLegacyHome: boolean }>,
    ): Promise<AuthTokenVerificationDisposition> {
        const result = await this.verifyTokenInternal(token, {
            provenance: options.allowLegacyHome ? "current_or_legacy" : "current",
        });
        if (isRejectedRestrictedCredential(result)) return result;
        return result ? { status: "verified", credential: result } : { status: "invalid" };
    }

    private async verifyTokenInternal(
        token: string,
        options: Readonly<{ provenance: "current" | "legacy" | "current_or_legacy"; allowExpired?: boolean }>,
    ): Promise<AuthTokenInternalVerification> {
        if (!this.tokens) {
            throw new Error('Auth module not initialized');
        }

        // API tokens have a reserved bearer prefix. A malformed token must not
        // fall through to the signed-token verifier or gain a second auth path.
        if (isApiTokenCandidate(token)) {
            if (options.provenance === "legacy") return null;
            const verifiedPat = await this.verifyPat(token);
            if (!verifiedPat.ok) {
                return null;
            }
            return {
                userId: verifiedPat.principalId,
                authTokenKind: "api_token",
                authority: verifiedPat.authority,
                legacy: false,
                apiTokenPrincipal: {
                    accountId: verifiedPat.accountId,
                    principalId: verifiedPat.principalId,
                    credentialId: verifiedPat.credentialId,
                    authority: verifiedPat.authority,
                    expiresAt: verifiedPat.expiresAt,
                    grant: verifiedPat.grant,
                    parentTokenId: verifiedPat.parentTokenId,
                    embedConfig: verifiedPat.embedConfig,
                    ...(verifiedPat.authenticationEvidence ? { authenticationEvidence: verifiedPat.authenticationEvidence } : {}),
                },
                ...(verifiedPat.authenticationEvidence ? { authenticationEvidence: verifiedPat.authenticationEvidence } : {}),
            };
        }

        let decoded: DecodedAuthToken | null | undefined = options.allowExpired ? undefined : this.tokenCache?.get(token);
        if (!decoded) {
            try {
                const verified = await this.tokens.verifier.verify(token,
                    options.allowExpired ? { allowExpired: true } : undefined);
                decoded = this.decodeAuthToken(verified, { allowLegacyHome: options.provenance !== "current" });
            } catch {
                log({ module: "auth", level: "error" }, "Token verification failed");
                return null;
            }
            if (!decoded) {
                return null;
            }
            // The cache retains only data that passed cryptographic verification.
            if (!options.allowExpired) this.tokenCache?.set(token, decoded);
        }

        if (decoded.legacy ? options.provenance === "current" : options.provenance === "legacy") return null;
        // A cached signature must retain the verifier's expiry boundary.
        if (!options.allowExpired && decoded.expiresAt !== undefined
            && decoded.expiresAt <= Math.floor(Date.now() / 1000)) return null;

        if (decoded.provenance.kind === "community_index_publisher") {
            const claims = CommunityIndexPublisherCredentialClaimsV1Schema.safeParse(
                this.asTokenExtras(decoded.extras)?.communityIndexPublisher,
            );
            if (!decoded.signInId || !claims.success
                || claims.data.issuerServerIdentityId !== await getOrCreateServerIdentityId(process.env)) return null;
        }

        if (decoded.restrictedMachine && decoded.restrictedMachine.homeId !== await getOrCreateServerIdentityId(process.env)) return null;

        // Cached claims still cross currentness at every request.
        const terminal = decoded.provenance.kind === "terminal" ? { extras: decoded.extras } : undefined;
        const requiresTerminalLookup = terminal && (
            !decoded.signInId || Object.hasOwn(this.asTokenExtras(terminal.extras) ?? {}, "deploymentAppEnrollment")
        );
        const currentCredential = await inTx(
            async tx => {
                const current = await this.isSignedCredentialCurrent(tx, {
                    accountId: decoded.userId, tokenEpoch: decoded.tokenEpoch, signInId: decoded.signInId, terminal,
                    legacySignIn: decoded.legacySignIn, predecessorMachine: decoded.predecessorMachine,
                });
                if (!current) return null;
                const managedEnrollment = decoded.managedEnrollment;
                if (managedEnrollment) {
                    if (!current.signIn) return null;
                    if (current.signIn.machineId !== null) return current.signIn.machineId === managedEnrollment.machineId ? current : null;
                    if (!await pendingManagedTerminalEnrollmentIsCurrentInTx(tx, {
                        accountId: decoded.userId, signInId: current.signIn.id, scope: managedEnrollment,
                    })) return null;
                    return { ...current, terminalCredential: {
                        signInId: current.signIn.id, pendingDeploymentAppEnrollment: false,
                        pendingManagedEnrollment: managedEnrollment,
                    } };
                }
                const scope = decoded.restrictedMachine;
                if (!scope) return current;
                if (!current.signIn) return null;
                if (current.signIn.machineId === null) return current;
                if (current.signIn.machineId !== scope.machineId) return null;
                const machine = await tx.machine.findFirst({
                    where: {
                        id: scope.machineId, accountId: decoded.userId, signInId: current.signIn.id,
                        installationId: scope.installationId, accessClass: 'restricted',
                        revokedAt: null, replacedByMachineId: null,
                    },
                    select: { id: true },
                });
                return machine ? current : null;
            },
            { readOnly: true, singleStatementRead: !requiresTerminalLookup && !decoded.restrictedMachine && !decoded.managedEnrollment },
        );
        if (!currentCredential) {
            return decoded.provenance.kind === "ephemeral_session_runner"
                ? REJECTED_EPHEMERAL_SESSION_RUNNER_CREDENTIAL
                : null;
        }

        const ephemeralSessionRunnerPrincipal = decoded.provenance.kind === "ephemeral_session_runner"
            ? await verifyCurrentEphemeralSessionRunnerPrincipal(decoded.userId, decoded.extras)
            : undefined;
        if (decoded.provenance.kind === "ephemeral_session_runner" && !ephemeralSessionRunnerPrincipal) {
            return REJECTED_EPHEMERAL_SESSION_RUNNER_CREDENTIAL;
        }

        return {
            userId: decoded.userId,
            ...currentCredential,
            tokenEpoch: decoded.tokenEpoch,
            extras: decoded.extras,
            ...(decoded.restrictedMachine ? { restrictedMachine: decoded.restrictedMachine } : {}),
            ...(decoded.otherComputer ? { otherComputer: decoded.otherComputer } : {}),
            authTokenKind: decoded.provenance.kind,
            authTokenMintedAuthority: decoded.provenance.authority,
            authority: resolveEffectiveCredentialAuthority({
                credentialKind: decoded.provenance.kind,
                mintedAuthority: decoded.provenance.authority,
                otherComputer: decoded.otherComputer,
            }),
            ...(decoded.provenance.v === 2 ? { authenticationEvidence: decoded.provenance.evidence } : {}),
            ...(ephemeralSessionRunnerPrincipal ? { ephemeralSessionRunnerPrincipal } : {}),
            legacy: decoded.legacy,
        };
    }

    /** One currentness owner for signed bearers and admitted work. */
    async isSignedCredentialCurrent(
        reader: Pick<Tx, "account" | "$queryRaw" | "machine" | "deployment">,
        { accountId, tokenEpoch, signInId, terminal, predecessorMachine, expectedAccountMode,
            legacySignIn }: SignedCredentialIdentity,
    ): Promise<SignedCredentialCurrentness | null> {
        if (tokenEpoch === undefined) return null;
        const joined = signInId === undefined ? null : await readSignedAccountSignIn(reader, accountId, signInId);
        if (signInId !== undefined && !joined) return null;
        const account = joined ? joined.account : await reader.account.findUnique({
            where: { id: accountId },
            select: { tokenEpoch: true, status: true, legacySignInsRevoked: true, encryptionMode: true },
        });
        if (!isSignedCredentialRecordCurrent({ tokenEpoch, signInId, expectedAccountMode, legacySignIn }, account)) return null;
        const pairingId = legacySignIn && terminal ? readLegacyPairingId(terminal.extras) : undefined;
        if (pairingId && !await isLegacyPairingCurrent(reader, accountId, pairingId)) return null;
        const legacyScope = legacySignIn ? { legacySignIn: true as const } : {};
        if (predecessorMachine) {
            if (!legacySignIn || signInId) return null;
            const { readMachinePredecessorInstallationInTx } = await import("@/app/machines/machinePredecessorInstallations");
            const installation = await readMachinePredecessorInstallationInTx(reader, accountId, predecessorMachine.machineId);
            return installation?.installationId === predecessorMachine.installationId
                ? { ...legacyScope, predecessorMachine, ...(pairingId ? { terminalCredential: { signInId: pairingId, pendingDeploymentAppEnrollment: false } } : {}) } : null;
        }
        const signIn = joined?.signIn;
        if (terminal && (!signIn || Object.hasOwn(this.asTokenExtras(terminal.extras) ?? {}, "deploymentAppEnrollment"))) {
            const terminalCredential = await readCurrentDeploymentAppTerminalCredentialInTx(reader, terminal.extras, accountId);
            return terminalCredential && { terminalCredential, ...(signIn ? { signIn } : {}), ...legacyScope };
        }
        return { ...legacyScope, ...(signIn ? { signIn } : {}) };
    }

    /** Consumes the same Account projection when a caller joins its job read. */
    isSignedCredentialAccountCurrent(
        account: Pick<SignedCredentialAccountRecord, 'tokenEpoch' | 'status'> | null,
        tokenEpoch: number | undefined,
    ): boolean {
        return isSignedCredentialAccountCurrent(account, tokenEpoch);
    }

    /** Verifies the fixed PAT format through its independent credential-row lifecycle. */
    async verifyPat(token: string, signal?: AbortSignal): Promise<VerifyPatResult> {
        if (!this.tokens) {
            throw new Error('Auth module not initialized');
        }
        signal?.throwIfAborted();

        const parsed = parseAccountApiTokenBearerV1(token);
        if (!parsed) {
            return { ok: false, reason: "invalid_token" };
        }

        const verified = await this.verifyParsedApiToken(parsed, signal);
        if (!verified) {
            return { ok: false, reason: "invalid_token" };
        }
        return {
            ok: true,
            accountId: verified.accountId,
            principalId: verified.accountId,
            credentialId: verified.credentialId,
            expiresAt: verified.expiresAt,
            authority: "account_automation",
            grant: verified.grant,
            parentTokenId: verified.parentTokenId,
            embedConfig: verified.embedConfig,
            ...(verified.authenticationEvidence ? { authenticationEvidence: verified.authenticationEvidence } : {}),
        };
    }

    /**
     * The signed external-Action capability selects one already-authenticated
     * PAT by immutable ids. This reader re-checks currentness from the same database row
     * owner as bearer verification without accepting or reconstructing its secret.
     */
    async verifyCurrentApiTokenPrincipal(
        principal: Readonly<{ accountId: string; principalId: string; credentialId: string }>,
        signal?: AbortSignal,
        reader: Pick<Tx, "accountApiToken"> = db,
    ): Promise<VerifiedApiTokenPrincipal | null> {
        signal?.throwIfAborted();
        if (principal.accountId !== principal.principalId) return null;
        const row = await reader.accountApiToken.findFirst({
            where: { id: principal.credentialId, accountId: principal.accountId },
            select: API_TOKEN_CURRENT_FIELDS,
        });
        const verified = await this.verifyCurrentApiTokenRow(row, signal, reader);
        return verified
            ? {
                accountId: verified.accountId,
                principalId: verified.accountId,
                credentialId: verified.credentialId,
                authority: "account_automation",
                expiresAt: verified.expiresAt,
                grant: verified.grant,
                parentTokenId: verified.parentTokenId,
                embedConfig: verified.embedConfig,
                ...(verified.authenticationEvidence
                    ? { authenticationEvidence: verified.authenticationEvidence }
                    : {}),
            }
            : null;
    }

    /** Withdraws the unrecorded device class without advancing any tracked device's epoch. */
    async signOutLegacySignIns(accountId: string, currentSignInId: string | undefined): Promise<boolean> {
        if (!currentSignInId) return false;
        await inTx(async tx => {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "exclusive");
            const retired = await tx.account.updateMany({
                where: { id: accountId, legacySignInsRevoked: false },
                data: { legacySignInsRevoked: true },
            });
            const upgraded = await tx.accountSignIn.findMany({ where: { accountId, method: "upgraded", id: { not: currentSignInId } }, select: { id: true } });
            for (const { id } of upgraded) await revokeAccountSignInInTx(tx, accountId, id);
            afterTx(tx, () => { for (const { id } of upgraded) eventRouter.disconnectSignInSockets(accountId, id); });
            if (retired.count) {
                await retireSignInBoundStateInTx(tx, accountId, "legacy");
                await completeAccountContentRootUpgradeInTx(tx, accountId);
                await markAccountChanged(tx, { accountId, kind: "account", entityId: ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1 });
            }
        });
        return true;
    }

    async signOutEverywhere(userId: string): Promise<number> {
        return inTx((tx) => this.signOutEverywhereInTx(tx, userId));
    }

    async signOutEverywhereInTx(tx: Tx, userId: string): Promise<number> {
        await acquireAccountSessionOwnerMetadataFenceInTx(tx, userId, "exclusive");
        // This owner invalidates signed sessions only. API tokens are explicit
        // long-lived automation credentials and retain their separate
        // revoke-one/revoke-all lifecycle.
        const account = await tx.account.update({
            where: { id: userId },
            data: { tokenEpoch: { increment: 1 }, legacySignInsRevoked: true },
            select: { tokenEpoch: true },
        });
        await tx.accountSignIn.deleteMany({ where: { accountId: userId } });
        await retireSignInBoundStateInTx(tx, userId, "all");
        // The new epoch already refuses arms sealed for this Home. A private Broker arm has no epoch check, so deleting the
        // Home's record is what stops it; the Broker keeps its own copy.
        await withdrawHostedEscrowArmsInTx(tx, userId, new Date(), 'account_change');
        // Every reader is withdrawn here, so the pending PQ upgrade may complete (as revoke-one and legacy sign-out do).
        await completeAccountContentRootUpgradeInTx(tx, userId);
        return account.tokenEpoch;
    }

    /** Lifecycle retirement composes both credential owners without opening a nested transaction. */
    async revokeAllAccountCredentialsInTx(tx: Tx, accountId: string, options?: { preserveEmbedSetup: true }): Promise<void> {
        await this.signOutEverywhereInTx(tx, accountId);
        await this.revokeAllApiTokensInTx(tx, accountId, options);
    }

    private async verifyParsedApiToken(
        parsed: ParsedAccountApiTokenBearerV1,
        signal?: AbortSignal,
    ): Promise<VerifiedApiToken | null> {
        signal?.throwIfAborted();
        const row = await db.accountApiToken.findUnique({
            where: { id: parsed.tokenId },
            select: API_TOKEN_CURRENT_FIELDS,
        });
        signal?.throwIfAborted();
        if (!row || !apiTokenSecretDigestMatches(row.secretDigest, parsed.secret)) {
            return null;
        }

        return this.verifyCurrentApiTokenRow(row, signal);
    }

    private async verifyCurrentApiTokenRow(
        row: CurrentApiTokenRow | null,
        signal?: AbortSignal,
        reader: Pick<Tx, "accountApiToken"> = db,
    ): Promise<VerifiedApiToken | null> {
        signal?.throwIfAborted();
        if (!row || row.secretDigest === MISSING_API_TOKEN_SECRET_DIGEST || !isActiveHomeAccountStatus(row.Account.status)) return null;
        const now = new Date();
        if (row.expiresAt && row.expiresAt <= now) {
            return null;
        }
        if (row.parentTokenId !== null && (row.expiresAt === null || !row.parent || row.parent.accountId !== row.accountId
            || row.parent.parentTokenId !== null || (row.parent.expiresAt && row.parent.expiresAt <= now))) return null;
        let grant: ApiTokenGrantV1;
        let embedConfig: EmbedConfigV1 | null;
        try {
            grant = readApiTokenGrant(row.accessGrant);
            embedConfig = readApiTokenEmbedConfig(row.parentTokenId === null ? row.embedConfig : row.parent?.embedConfig);
        } catch { return null; }
        // Another token chose these Actions, or an Embed's form that doesn't list them: they are nobody's yes.
        if (row.parentTokenId !== null || embedConfig !== null) grant = { ...grant, followsApprovalSettings: true };

        await this.recordApiTokenLastUse({
            tokenId: row.id,
            lastUsedAt: row.lastUsedAt,
            now,
            reader,
            renews: row.parentTokenId === null && grant.oauth !== undefined,
        });
        signal?.throwIfAborted();
        const authenticationEvidence = parseAuthenticationEvidenceSnapshot(row.authenticationEvidence)?.evidence;
        return {
            accountId: row.accountId,
            credentialId: row.id,
            expiresAt: row.expiresAt,
            grant,
            parentTokenId: row.parentTokenId,
            embedConfig,
            ...(authenticationEvidence ? { authenticationEvidence } : {}),
        };
    }

    private async recordApiTokenLastUse(params: Readonly<{
        tokenId: string;
        lastUsedAt: Date | null;
        now: Date;
        reader: Pick<Tx, "accountApiToken">;
        renews: boolean;
    }>): Promise<void> {
        const threshold = new Date(params.now.getTime() - CREDENTIAL_LAST_USED_UPDATE_INTERVAL_MS);
        if (params.lastUsedAt && params.lastUsedAt > threshold) {
            return;
        }

        try {
            await params.reader.accountApiToken.updateMany({
                where: {
                    id: params.tokenId,
                    OR: [
                        { lastUsedAt: null },
                        { lastUsedAt: { lte: threshold } },
                    ],
                },
                data: { lastUsedAt: params.now, ...(params.renews
                    ? { expiresAt: new Date(params.now.getTime() + API_TOKEN_OAUTH_CONNECTION_UNUSED_DAYS * 24 * 60 * 60 * 1000) } : {}) },
            });
        } catch {
            // Activity metadata must not become an availability dependency for
            // an otherwise valid API token, and this path never logs a bearer.
            log({ module: "auth", level: "warn" }, "API token last-used update failed");
        }
    }

    private decodeAuthToken(
        verified: unknown,
        options: Readonly<{ allowLegacyHome: boolean }>,
    ): DecodedAuthToken | null {
        if (typeof verified !== "object" || verified === null || Array.isArray(verified)) {
            return null;
        }

        const payload = verified as Readonly<Record<string, unknown>>;
        const userCandidate = payload.user ?? payload.userId;
        const userId = typeof userCandidate === "string" ? userCandidate.trim() : "";
        if (!userId) {
            return null;
        }

        const tokenExtras = this.asTokenExtras(payload.extras) ?? {};

        const decodedProvenance = readAuthTokenProvenance(payload, options);
        if (!decodedProvenance) return null;
        const { provenance, legacy } = decodedProvenance;

        const rawTokenEpoch = payload.tokenEpoch ?? tokenExtras.tokenEpoch;
        if (rawTokenEpoch === undefined && !legacy) {
            return null;
        }
        const tokenEpoch = rawTokenEpoch === undefined ? 0 : rawTokenEpoch;
        if (
            typeof tokenEpoch !== "number"
            || !Number.isSafeInteger(tokenEpoch)
            || tokenEpoch < 0
        ) {
            return null;
        }

        const { sid, readinessProbe, predecessorMachine: rawPredecessorMachine, ...publicExtras } = tokenExtras;
        const predecessorMachine = rawPredecessorMachine === undefined
            ? undefined : PredecessorMachineCredentialScopeV1Schema.safeParse(rawPredecessorMachine);
        if (predecessorMachine && (!predecessorMachine.success || legacy || sid !== undefined
            || readinessProbe === true || provenance.kind !== "terminal")) return null;
        if (sid !== undefined && (typeof sid !== "string" || sid.length === 0 || legacy)) return null;
        const restrictedMachine = provenance.kind === "restricted_machine"
            ? RestrictedMachineCredentialScopeV1Schema.safeParse(publicExtras.restrictedMachine)
            : undefined;
        if (restrictedMachine && (!restrictedMachine.success || sid === undefined || readinessProbe === true)) return null;
        const managedEnrollment = publicExtras.managedEnrollment === undefined
            ? undefined : ManagedTerminalEnrollmentScopeSchema.safeParse(publicExtras.managedEnrollment);
        if (managedEnrollment && (!managedEnrollment.success || legacy || sid === undefined
            || readinessProbe === true || provenance.kind !== "terminal")) return null;
        const otherComputer = publicExtras.otherComputer === undefined
            ? undefined : OtherComputerSignInV1Schema.safeParse(publicExtras.otherComputer);
        if (otherComputer && (!otherComputer.success || legacy || sid === undefined
            || readinessProbe === true || provenance.kind !== "terminal")) return null;
        const legacySignIn = sid === undefined && (legacy || readinessProbe !== true)
            && (provenance.kind === "account" || provenance.kind === "terminal" || provenance.kind === "account_directory");
        return {
            userId,
            ...(typeof payload.expiresAt === 'number' ? { expiresAt: payload.expiresAt } : {}),
            ...(sid !== undefined ? { signInId: sid } : {}),
            ...(predecessorMachine?.success ? { predecessorMachine: predecessorMachine.data } : {}),
            ...(restrictedMachine?.success ? { restrictedMachine: restrictedMachine.data } : {}),
            ...(managedEnrollment?.success ? { managedEnrollment: managedEnrollment.data } : {}),
            ...(otherComputer?.success ? { otherComputer: otherComputer.data } : {}),
            legacySignIn,
            extras: this.withoutProvenance(
                this.withoutTokenEpoch(publicExtras),
                legacy,
            ),
            tokenEpoch,
            provenance,
            legacy,
        };
    }

    private asTokenExtras(value: unknown): Readonly<Record<string, unknown>> | null {
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            return null;
        }
        return value as Readonly<Record<string, unknown>>;
    }

    private withoutTokenEpoch(extras: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
        const { tokenEpoch: _tokenEpoch, ...publicExtras } = extras;
        return publicExtras;
    }

    private withoutProvenance(
        extras: Readonly<Record<string, unknown>>,
        legacy: boolean,
    ): Readonly<Record<string, unknown>> {
        if (legacy) return extras;
        const { provenance: _provenance, ...publicExtras } = extras;
        return publicExtras;
    }
    
    getCacheStats(): { size: number; oldestEntry: number | null } {
        if (!this.tokenCache || this.tokenCache.size === 0) {
            return { size: 0, oldestEntry: null };
        }

        return {
            size: this.tokenCache.size,
            oldestEntry: this.tokenCache.peekOldestAccessedAt()
        };
    }
    
    async createOauthStateToken(payload: OAuthStatePayload): Promise<string> {
        if (!this.tokens) {
            throw new Error("Auth module not initialized");
        }
        const oauthStateTokens = await this.getOauthStateTokens();

        const provider = payload.provider?.toString().trim().toLowerCase() ?? "";
        if (!provider) {
            throw new Error("Invalid OAuth provider");
        }

        const flow = payload.flow;
        if (flow !== "auth" && flow !== "connect") {
            throw new Error(`Invalid OAuth flow: ${String(flow)}`);
        }
        const sid = payload.sid?.toString().trim() || null;
        const userId = payload.userId?.toString().trim() || null;
        const publicKey = payload.publicKey?.toString().trim() || null;
        const proofHash = payload.proofHash?.toString().trim() || null;
        const purposeRaw = payload.purpose ?? null;
        if (
            purposeRaw !== null
            && purposeRaw !== "account_encryption_first_key"
            && purposeRaw !== "account_password_enrollment"
            && purposeRaw !== "account_directory"
            && purposeRaw !== "team_admission"
            && purposeRaw !== "github_app_installation_verification"
            && purposeRaw !== "github_app_manifest_setup"
            && purposeRaw !== "supporter_github"
            && purposeRaw !== "supporter_discord"
        ) {
            // The purpose union is closed and server-controlled. An unknown
            // purpose must never silently downgrade to an ordinary full-auth
            // state.
            throw new Error("Invalid OAuth purpose");
        }
        const purpose = purposeRaw;
        const endpointUrl = payload.endpointUrl?.toString().trim() || null;
        const endpointServerIdentityId =
            payload.endpointServerIdentityId?.toString().trim() || null;
        const canonicalServerUrl =
            payload.canonicalServerUrl?.toString().trim() || null;
        const requestDigestCandidate =
            (purpose === "account_password_enrollment"
                ? PasswordCredentialMutationDigestV1Schema
                : AccountEncryptionMigrateExternalAuthBindingDigestV1Schema)
                .safeParse(
                    payload.requestDigest
                        ?.toString()
                        .trim(),
                );
        const requestDigest =
            requestDigestCandidate.success
                ? requestDigestCandidate.data
                : null;
        if (
            (purpose === "account_encryption_first_key" || purpose === "account_password_enrollment")
            && (
                flow !== "auth"
                || !userId
                || !proofHash
                || !requestDigest
                || publicKey !== null
                || endpointUrl !== null
                || endpointServerIdentityId !== null
                || canonicalServerUrl !== null
            )
        ) {
            throw new Error("Invalid OAuth first-key step-up binding");
        }
        if (
            purpose === "account_directory"
            && (
                flow !== "auth"
                || userId !== null
                || !endpointUrl
                || !endpointServerIdentityId
                || !canonicalServerUrl
                || requestDigest !== null
                || ((publicKey === null) === (proofHash === null))
            )
        ) {
            throw new Error("Invalid OAuth account-directory binding");
        }
        if (
            purpose === "team_admission"
            && (
                flow !== "auth"
                || userId !== null
                || requestDigest !== null
                || endpointUrl !== null
                || endpointServerIdentityId !== null
                || canonicalServerUrl !== null
                || ((publicKey === null) === (proofHash === null))
            )
        ) {
            throw new Error("Invalid OAuth Team-admission binding");
        }
        if (
            (purpose === "github_app_installation_verification" || purpose === "github_app_manifest_setup")
            && (
                flow !== "connect"
                || !userId
                || publicKey !== null
                || proofHash !== null
                || requestDigest !== null
                || endpointUrl !== null
                || endpointServerIdentityId !== null
                || canonicalServerUrl !== null
            )
        ) {
            throw new Error("Invalid GitHub App setup binding");
        }
        if ((purpose === "supporter_github" || purpose === "supporter_discord") && (
            flow !== "connect" || provider !== (purpose === "supporter_github" ? "github" : "discord") || !sid || userId !== null
            || publicKey !== null || proofHash !== null || requestDigest !== null
            || endpointUrl !== null || endpointServerIdentityId !== null || canonicalServerUrl !== null
        )) throw new Error("Invalid supporter link binding");
        if (
            purpose === null
            && (endpointUrl !== null || endpointServerIdentityId !== null || canonicalServerUrl !== null)
        ) {
            // Endpoint binding fields only travel with the directory purpose.
            throw new Error("Invalid OAuth endpoint binding");
        }

        return await oauthStateTokens.oauthStateGenerator.new({
            user: "oauth-state",
            extras: {
                provider,
                flow,
                sid,
                userId,
                publicKey,
                proofHash,
                purpose,
                requestDigest,
                endpointUrl,
                endpointServerIdentityId,
                canonicalServerUrl,
            },
        });
    }

    async verifyOauthStateToken(token: string): Promise<{
        flow: "connect" | "auth";
        provider: string;
        sid: string | null;
        userId: string | null;
        publicKey: string | null;
        proofHash: string | null;
        purpose?: OAuthStatePurpose;
        requestDigest?: string;
        endpointUrl?: string;
        endpointServerIdentityId?: string;
        canonicalServerUrl?: string;
    } | null> {
        if (!this.tokens) {
            throw new Error("Auth module not initialized");
        }

        try {
            const oauthStateTokens = await this.getOauthStateTokens();
            const verified: any = await oauthStateTokens.oauthStateVerifier.verify(token);
            if (!verified) {
                return null;
            }

            if (verified.user !== "oauth-state") return null;
            const extras = verified.extras ?? {};
            const provider = typeof extras.provider === "string" ? extras.provider.trim().toLowerCase() : "";
            const flow = extras.flow === "auth" ? "auth" : extras.flow === "connect" ? "connect" : null;
            if (!provider || !flow) return null;
            const purposeRaw =
                typeof extras.purpose === "string" && extras.purpose.trim()
                    ? extras.purpose
                    : null;
            if (
                purposeRaw !== null
                && purposeRaw !== "account_encryption_first_key"
                && purposeRaw !== "account_password_enrollment"
                && purposeRaw !== "account_directory"
                && purposeRaw !== "team_admission"
                && purposeRaw !== "github_app_installation_verification"
                && purposeRaw !== "github_app_manifest_setup"
                && purposeRaw !== "supporter_github"
                && purposeRaw !== "supporter_discord"
            ) {
                // Unknown/future purpose markers fail closed instead of
                // degrading the continuation into an ordinary full-auth state.
                return null;
            }
            const purpose = purposeRaw;
            const endpointUrl =
                typeof extras.endpointUrl === "string" && extras.endpointUrl.trim()
                    ? extras.endpointUrl.trim()
                    : null;
            const endpointServerIdentityId =
                typeof extras.endpointServerIdentityId === "string" && extras.endpointServerIdentityId.trim()
                    ? extras.endpointServerIdentityId.trim()
                    : null;
            const canonicalServerUrl =
                typeof extras.canonicalServerUrl === "string" && extras.canonicalServerUrl.trim()
                    ? extras.canonicalServerUrl.trim()
                    : null;
            const userId =
                typeof extras.userId === "string" && extras.userId.trim()
                    ? extras.userId.trim()
                    : null;
            const publicKey =
                typeof extras.publicKey === "string" && extras.publicKey.trim()
                    ? extras.publicKey.trim()
                    : null;
            const proofHash =
                typeof extras.proofHash === "string" && extras.proofHash.trim()
                    ? extras.proofHash.trim()
                    : null;
            const requestDigestCandidate =
                (purpose === "account_password_enrollment"
                    ? PasswordCredentialMutationDigestV1Schema
                    : AccountEncryptionMigrateExternalAuthBindingDigestV1Schema)
                    .safeParse(
                        typeof extras.requestDigest
                            === "string"
                            ? extras.requestDigest.trim()
                            : null,
                    );
            const requestDigest =
                requestDigestCandidate.success
                    ? requestDigestCandidate.data
                    : null;
            if (
                (purpose === "account_encryption_first_key" || purpose === "account_password_enrollment")
                && (
                    flow !== "auth"
                    || !userId
                    || !proofHash
                    || !requestDigest
                    || publicKey !== null
                    || endpointUrl !== null
                    || endpointServerIdentityId !== null
                    || canonicalServerUrl !== null
                )
            ) {
                return null;
            }
            if (
                purpose === "account_directory"
                && (
                    flow !== "auth"
                    || userId !== null
                    || !endpointUrl
                    || !endpointServerIdentityId
                    || !canonicalServerUrl
                    || requestDigest !== null
                    || ((publicKey === null) === (proofHash === null))
                )
            ) {
                return null;
            }
            if (
                purpose === "team_admission"
                && (
                    flow !== "auth"
                    || userId !== null
                    || requestDigest !== null
                    || endpointUrl !== null
                    || endpointServerIdentityId !== null
                    || canonicalServerUrl !== null
                    || ((publicKey === null) === (proofHash === null))
                )
            ) {
                return null;
            }
            if (
                (purpose === "github_app_installation_verification" || purpose === "github_app_manifest_setup")
                && (
                    flow !== "connect"
                    || !userId
                    || publicKey !== null
                    || proofHash !== null
                    || requestDigest !== null
                    || endpointUrl !== null
                    || endpointServerIdentityId !== null
                    || canonicalServerUrl !== null
                )
            ) {
                return null;
            }
            const sid = typeof extras.sid === "string" && extras.sid.trim() ? extras.sid.trim() : null;
            if ((purpose === "supporter_github" || purpose === "supporter_discord") && (
                flow !== "connect" || provider !== (purpose === "supporter_github" ? "github" : "discord") || !sid || userId !== null
                || publicKey !== null || proofHash !== null || requestDigest !== null
                || endpointUrl !== null || endpointServerIdentityId !== null || canonicalServerUrl !== null
            )) return null;
            if (
                purpose === null
                && (endpointUrl !== null || endpointServerIdentityId !== null || canonicalServerUrl !== null)
            ) {
                // Endpoint binding fields only travel with the directory purpose.
                return null;
            }

            return {
                flow,
                provider,
                sid,
                userId,
                publicKey,
                proofHash,
                ...(purpose ? { purpose } : {}),
                ...(purpose && requestDigest ? { requestDigest } : {}),
                ...(purpose === "account_directory" && endpointUrl
                    ? { endpointUrl }
                    : {}),
                ...(purpose === "account_directory" && endpointServerIdentityId
                    ? { endpointServerIdentityId }
                    : {}),
                ...(purpose === "account_directory" && canonicalServerUrl
                    ? { canonicalServerUrl }
                    : {}),
            };
        } catch (error) {
            if (isOAuthStateUnavailableError(error)) {
                return null;
            }
            // Avoid logging the raw token or verifier error payloads (which can include sensitive details).
            log({ module: "auth", level: "error" }, "OAuth state token verification failed");
            return null;
        }
    }

    // Cleanup old entries (optional - can be called periodically)
    cleanup(): void {
        this.tokenCache?.pruneExpired();

        const stats = this.getCacheStats();
        log({ module: 'auth' }, `Token cache size: ${stats.size} entries`);
    }
}

// Global instance
export const auth = new AuthModule();
