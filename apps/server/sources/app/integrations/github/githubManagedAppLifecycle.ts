import { z } from "zod/mini";
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 } from "@happier-dev/protocol/plugins/contributions/webhooks";
import type { HomeAdministrationEventDetailV1 } from '@happier-dev/protocol/home/governance';
import type { GitHubAppCloneCredentialRefusalV1, GitHubChannelRepositoryCredentialRefusalV1, GitHubChannelRepositoryCredentialV1, ManagedGitHubAppBrokerReferenceV1, ManagedGitHubAppTeamConsumerV1, ManagedGitHubAppCloneSourcesInputV1 } from '@happier-dev/protocol/identity/githubApps';
import { sameBrokerOwnerV1 } from "@happier-dev/protocol/broker/brokerJobV1";
import { randomUUID } from "node:crypto";
import type { Octokit } from "octokit";
import { normalizeScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm';
import { readAdmittedProjectRepositorySetterAccountIdsInTx } from '@/app/projects/sources/projectSourceService';

import {
    readHomeGovernanceAccountInTx,
    resolveHomeGovernanceAuthority,
} from "@/app/home/governance/homeCapabilities";
import type { ProviderCatalogContext } from "@/app/auth/providers/providerReference";
import {
    createIdentityProviderInstanceInTx,
    acquireIdentityProviderMutationAdmissionInTx,
} from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import type { TeamOperationAuthenticationContext } from "@/app/teams/actorContext";
import { authorizeTeamIdentityAdministrationInTx } from "@/app/teams/identity/teamIdentityAdministrationAuthority";
import type { TeamIdentityErrorCodeV1 } from "@happier-dev/protocol/teams";
import { resolveManagedIdentityNetworkPolicyInTx } from "@/app/auth/providers/managed/managedIdentityNetworkPolicy";
import { readHomeGovernancePolicyInTx } from "@/app/home/governance/governancePolicy";
import { readHomeConfigEnvInTx } from "@/app/home/settings/homeSettings";
import { readHomeGithubAppConfiguration, readSharedGitHubWebhookVerifierReferenceV1 } from "@/app/plugins/webhooks/homeGithubApp";
import { resolveSignedSharedWebhookRouteInTxV1 } from "@/app/plugins/webhooks/routeStore";
import { withdrawHomeBrokerCredential } from "@/app/deployments/privateBroker/submitPrivateBrokerOperation";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { readPrismaUniqueConstraint } from "@/storage/prismaErrors";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { isSeatedTeamRole, resolveTeamMembershipContextsInTx } from '@/app/teams/memberships/effectiveMembership';
import type { TeamDirectorySourceState } from "@/storage/enums.generated";
import { getActivePrismaRuntime } from "@/storage/prisma";
import {
    applyGitHubAppSecretReplacementV1,
    createGitHubAppRegistrationConfigV1,
    decryptGitHubAppRegistrationSecretsV1,
    encryptGitHubAppRegistrationSecretsV1,
    parseGitHubAppRegistrationConfigV1,
    parseGitHubPermissionsV1,
    projectGitHubAppInstallationRequirementsV1,
    projectGitHubAppSecretHealthV1,
    validateGitHubAppInstallationEvidenceV1,
    type GitHubAppConsumerPurposeV1,
    type GitHubAppRegistrationSecretReplacementV1,
    type GitHubAppManagementAuthenticationV1,
    type GitHubAppRegistrationSecretsV1,
    type GitHubAppSecretHealthV1,
} from "./githubManagedApp";
import {
    canGitHubUserReadRepository,
    createPurposeNarrowedGitHubInstallationOctokit,
    readGitHubHttpStatus,
} from "./githubAppInstallationClient";
import {
    readGitHubAppAccess,
    readGitHubAppInstallationEvidence,
    readGitHubAppUserSignIn,
    readGitHubScopedApp,
    verifyGitHubOrganizationAdministrator,
} from "./githubAppHomeClient";
import { GitHubDirectoryRequestError } from "./githubDirectoryAdapter";
import {
    MANAGED_GITHUB_APP_CALLBACK_PROVIDER_ID,
    createManagedGitHubUserOAuthProvider,
    managedGitHubAppUserAuthorizationCallbackUrl,
} from "./githubManagedUserOAuth";
import type { OAuthFlowProvider } from "@/app/oauth/providers/types";
import { resolveGitHubApiUserEndpoint } from "@/app/auth/providers/github/endpoints";
import { createExternalAuthorizeAttempt } from "@/app/api/routes/connect/oauthExternal/createExternalAuthorizeUrl";
import { BrokerOAuthStartError } from "@/app/api/routes/connect/oauthExternal/brokerSignInBrowserAttempt";
import { isHappierCloudCredentialDeployment, resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";
import { isManagedGitHubHostApprovedByHome } from "./githubAppInstallationEligibility";
import { publishHomeGovernanceChangedInTx } from "@/app/home/governance/governanceChanges";
import { recordHomeAdministrationEventInTx } from "@/app/home/audit/homeAdministrationEvents";
import {
    publishGitHubAppRegistrationTeamsChangedInTx,
    publishTeamChangedInTx,
    readGitHubAppRegistrationTeamsChangeAudienceInTx,
    readGitHubAppRegistrationTeamIdsInTx,
} from "@/app/teams/teamChanges";

const GitHubAppRegistrationStateSchema = z.enum([
    "draft",
    "verified",
    "disabled",
    "needs_attention",
]);

type GitHubAppRegistrationState = z.infer<typeof GitHubAppRegistrationStateSchema>;

const GitHubAppVerificationHealthV1Schema = z.strictObject({
    v: z.literal(1),
    status: z.optional(z.literal("verified")),
    brokerEntryId: z.optional(z.uuid()),
});

function readVerificationBrokerEntryId(health: unknown): string | undefined {
    return GitHubAppVerificationHealthV1Schema.safeParse(health).data?.brokerEntryId;
}

interface GitHubAppRegistrationRow {
    id: string;
    ownerTeamId: string | null;
    githubHost: string;
    githubAppId: bigint;
    githubClientId: string;
    githubAppSlug: string | null;
    githubOwnerId: bigint | null;
    githubOwnerLogin: string | null;
    config: unknown;
    encryptedSecrets: Uint8Array<ArrayBufferLike>;
    revision: number;
    securityRevision: number;
    state: string;
    verificationHealth: unknown;
    lastVerifiedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

export interface GitHubAppRegistrationView {
    id: string;
    owner: Readonly<{ kind: "home" }> | Readonly<{ kind: "team"; teamId: string }>;
    githubHost: string;
    githubAppId: bigint;
    githubClientId: string;
    githubAppSlug: string | null;
    githubOwnerId: bigint | null;
    githubOwnerLogin: string | null;
    revision: number;
    securityRevision: number;
    state: GitHubAppRegistrationState;
    secretHealth: GitHubAppSecretHealthV1;
    /** The private credential service holds the keys and answers GitHub's sign-in callback. */
    /** The private credential service keeps this App's keys. */
    broker?: ManagedGitHubAppBrokerReferenceV1;
    lastVerifiedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

function normalizeGitHubHost(value: string): string {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
        throw new Error("GitHub App host must be an HTTPS origin");
    }
    if (url.pathname !== "/") throw new Error("GitHub App host must not contain a path");
    const origin = url.origin.toLowerCase();
    if (origin.length > 512) throw new Error("GitHub App host is too long");
    return origin;
}

function normalizeRequiredText(value: string, field: string): string {
    const normalized = value.trim();
    if (!normalized || normalized.length > 256) throw new Error(`${field} is invalid`);
    return normalized;
}

function normalizeOptionalText(value: string | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const normalized = value.trim();
    if (normalized.length > 256) throw new Error("GitHub App text is too long");
    return normalized || null;
}

async function authorizeHomeAuthenticationManagementInTx(tx: Tx, actorAccountId: string): Promise<boolean> {
    const actor = await readHomeGovernanceAccountInTx(tx, actorAccountId);
    return resolveHomeGovernanceAuthority(actor).manageAuthentication;
}

function ownerTeamId(owner: ProviderCatalogContext): string | null {
    return owner.kind === "home" ? null : owner.teamId;
}

type GitHubAppAuditDetail = Extract<HomeAdministrationEventDetailV1, { action: `github_app.${string}` }>;

/** The name people know an App by: its slug, or its App id when GitHub gave it none. */
function gitHubAppAuditName(row: Readonly<{ githubAppSlug: string | null; githubAppId: bigint }>): string {
    return row.githubAppSlug ?? `App ${row.githubAppId.toString()}`;
}

/**
 * Publishes a committed App change to its owner. A Home-owned change is Home administration, so
 * it is also recorded in Activity in the same transaction; the summary names the App and, for a
 * secret rotation, only that secrets were replaced.
 */
async function publishGitHubAppOwnerChangedInTx(
    tx: Tx,
    owner: ProviderCatalogContext,
    registrationId: string,
    audit: Readonly<{ actorAccountId: string; detail: GitHubAppAuditDetail }>,
): Promise<void> {
    if (owner.kind === "home") {
        await recordHomeAdministrationEventInTx(tx, {
            actor: { kind: "account", accountId: audit.actorAccountId },
            target: { kind: "github_app", id: registrationId },
            detail: audit.detail,
        });
        await publishHomeGovernanceChangedInTx(tx, { facet: "managedGitHubApp" });
        await publishGitHubAppRegistrationTeamsChangedInTx(tx, { registrationId });
        return;
    }
    await publishTeamChangedInTx(tx, { teamId: owner.teamId });
}

function rowHasOwner(row: Pick<GitHubAppRegistrationRow, "ownerTeamId">, owner: ProviderCatalogContext): boolean {
    return row.ownerTeamId === ownerTeamId(owner);
}

async function acquireGitHubAppMutationAdmissionInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        owner: ProviderCatalogContext;
        registrationId?: string;
        installationId?: string;
    }>,
): Promise<() => Promise<void>> {
    const registrationId = input.registrationId ?? (input.installationId
        ? (await tx.gitHubAppInstallation.findUnique({ where: { id: input.installationId }, select: { registrationId: true } }))?.registrationId
        : undefined);
    const readAudience = () => registrationId
        ? readGitHubAppRegistrationTeamsChangeAudienceInTx(tx, { registrationId }) : Promise.resolve([]);
    const audience = await readAudience();
    const readTeamIds = () => registrationId
        ? readGitHubAppRegistrationTeamIdsInTx(tx, registrationId) : Promise.resolve([]);
    const teamIds = await readTeamIds();
    const recheckProvider = await acquireIdentityProviderMutationAdmissionInTx(tx, {
        owner: input.owner, additionalAccountIds: [input.actorAccountId, ...audience],
        additionalTeamIds: teamIds,
    });
    const captured = new Set(audience);
    const recheck = async () => {
        await recheckProvider();
        if ((await readAudience()).some(accountId => !captured.has(accountId))) {
            throw new TransactionReplayRequiredError("transaction-account-audience-changed");
        }
    };
    await recheck();
    return recheck;
}

async function ensureManagedGitHubIdentityProviderCandidateInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        owner: ProviderCatalogContext;
        installationId: string;
        organizationLogin: string;
    }>,
): Promise<void> {
    const existing = await tx.identityProviderInstance.findFirst({
        where: {
            ownerTeamId: ownerTeamId(input.owner),
            kind: "github_app_identity",
            githubAppInstallationId: input.installationId,
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, enabled: true, revision: true, securityRevision: true },
    });
    if (!existing) {
        const created = await createIdentityProviderInstanceInTx(tx, {
            owner: input.owner,
            kind: "github_app_identity",
            displayName: `${input.organizationLogin} GitHub`,
            config: { v: 1, kind: "github_app_identity" },
            secrets: null,
            githubAppInstallationId: input.installationId,
            createdByAccountId: input.actorAccountId,
        });
        if (created.status !== "created") throw new Error("github_identity_provider_invalid");
    }
}

/**
 * Every Team-owned GitHub App effect carries the operation's authentication
 * context, exactly as the other Team identity surfaces do. Home-owned effects
 * leave it absent.
 */
export type GitHubAppManagementAuthorizationInput =
    Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        owner: ProviderCatalogContext;
    }>;

/**
 * Why a GitHub App management effect was refused.
 *
 * `forbidden` is the capability answer. The two authentication codes are the
 * canonical Team identity-administration authority's own recovery outcomes and
 * travel to the client unchanged, exactly as the Home's managed identity
 * providers already forward them: a Team owner whose sign-in did not use an
 * accepted method must be told to re-authenticate, not that they are not
 * allowed to administer their own App.
 */
export type GitHubAppManagementRefusal =
    | "forbidden"
    | Extract<TeamIdentityErrorCodeV1, "team_authentication_required" | "team_authentication_unavailable">;

export type GitHubAppManagementAuthorization = Readonly<{
    status: "authorized" | GitHubAppManagementRefusal;
}>;

/**
 * The one authorization every GitHub App management effect asks.
 *
 * Home-owned Apps are Home authentication administration and stay independent.
 * A Team-owned App is that Team's identity administration, so the Team branch
 * delegates to the canonical Team identity-administration authority: the same
 * membership, capability and credential-qualification decision the Team's OIDC
 * providers, directory sources and connections already consume. Restricted
 * Teams therefore hold their own App exactly as they hold every other identity
 * surface, and no second policy lives here.
 */
export async function authorizeGitHubAppManagementInTx(
    tx: Tx,
    input: GitHubAppManagementAuthorizationInput,
    operation?: "view" | "mutate",
): Promise<GitHubAppManagementAuthorization> {
    if (input.owner.kind === "home") {
        return {
            status: await authorizeHomeAuthenticationManagementInTx(tx, input.actorAccountId)
                ? "authorized"
                : "forbidden",
        };
    }
    const authority = await authorizeTeamIdentityAdministrationInTx(tx, {
        teamId: input.owner.teamId,
        actorAccountId: input.actorAccountId,
        env: input.env,
        authenticationEvidence: input.authenticationEvidence,
        authenticationAuthority: input.authenticationAuthority,
        legacyHomeCredential: input.legacyHomeCredential,
    }, operation);
    if (authority.ok) return { status: "authorized" };
    return {
        status: authority.error === "team_authentication_required"
            || authority.error === "team_authentication_unavailable"
            ? authority.error
            : "forbidden",
    };
}

/**
 * The initiating request's server-stamped authentication facts, carried across
 * the GitHub browser round trip.
 *
 * A GitHub redirect carries no Happier bearer, so the finalizer cannot read the
 * caller's credential from the request. Persisting exactly these two facts lets
 * it re-run the same authorization with what the server observed, never with a
 * client-supplied claim. Absent facts stay absent: the qualification then fails
 * closed for a restricted Team.
 */
export function projectGitHubAppManagementAuthenticationV1(
    input: Partial<TeamOperationAuthenticationContext>,
): GitHubAppManagementAuthenticationV1 | undefined {
    if (input.authenticationAuthority === undefined) return undefined;
    return {
        authenticationAuthority: input.authenticationAuthority,
        ...(input.authenticationEvidence === undefined
            ? {}
            : { authenticationEvidence: [...input.authenticationEvidence] }),
    };
}

function projectRegistration(
    row: GitHubAppRegistrationRow,
    secrets: GitHubAppRegistrationSecretsV1,
): GitHubAppRegistrationView {
    parseGitHubAppRegistrationConfigV1(row.config);
    return Object.freeze({
        id: row.id,
        owner: row.ownerTeamId === null
            ? Object.freeze({ kind: "home" as const })
            : Object.freeze({ kind: "team" as const, teamId: row.ownerTeamId }),
        githubHost: row.githubHost,
        githubAppId: row.githubAppId,
        githubClientId: row.githubClientId,
        githubAppSlug: row.githubAppSlug,
        githubOwnerId: row.githubOwnerId,
        githubOwnerLogin: row.githubOwnerLogin,
        revision: row.revision,
        securityRevision: row.securityRevision,
        state: GitHubAppRegistrationStateSchema.parse(row.state),
        secretHealth: projectGitHubAppSecretHealthV1(secrets),
        ...(secrets.broker ? { broker: secrets.broker.reference } : {}),
        lastVerifiedAt: row.lastVerifiedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    });
}

function decryptRegistrationSecrets(row: GitHubAppRegistrationRow): GitHubAppRegistrationSecretsV1 {
    return decryptGitHubAppRegistrationSecretsV1({
        registrationId: row.id,
        encryptedSecrets: Uint8Array.from(row.encryptedSecrets),
    });
}

const registrationSelect = {
    id: true,
    ownerTeamId: true,
    githubHost: true,
    githubAppId: true,
    githubClientId: true,
    githubAppSlug: true,
    githubOwnerId: true,
    githubOwnerLogin: true,
    config: true,
    encryptedSecrets: true,
    revision: true,
    securityRevision: true,
    state: true,
    verificationHealth: true,
    lastVerifiedAt: true,
    createdAt: true,
    updatedAt: true,
} as const;

export type GitHubAppRegistrationWriteRefusal = Readonly<{ status: "broker_operation_unavailable" }>;

export function readGitHubAppRegistrationWriteRefusal(env?: NodeJS.ProcessEnv): GitHubAppRegistrationWriteRefusal | null {
    return isHappierCloudCredentialDeployment(env) ? { status: "broker_operation_unavailable" } : null;
}

type GitHubAppBrokerSecretsInput = Readonly<{ broker: ManagedGitHubAppBrokerReferenceV1 }>;

function sameGitHubAppBrokerReference(previous: ManagedGitHubAppBrokerReferenceV1, next: ManagedGitHubAppBrokerReferenceV1): boolean {
    return previous.v === next.v && previous.homeId === next.homeId && previous.brokerId === next.brokerId
        && sameBrokerOwnerV1(previous.owner, next.owner) && previous.entryDigest === next.entryDigest
        && previous.permissionId === next.permissionId && previous.permissionDigest === next.permissionDigest;
}

/** GitHub and the credential service name the App before this Home keeps the permission to use it. */
async function resolveGitHubAppBrokerSecrets(
    params: GitHubAppManagementAuthorizationInput,
    { broker }: GitHubAppBrokerSecretsInput,
    expected: Readonly<{ githubHost: string; githubAppId: bigint }>,
) {
    const authority = await inTx(tx => authorizeGitHubAppManagementInTx(tx, params));
    if (authority.status !== "authorized") return { status: authority.status };
    if (!sameBrokerOwnerV1(broker.owner, params.owner)) return { status: "github_app_mismatch" as const };
    let app: Awaited<ReturnType<typeof readGitHubScopedApp<"describe">>>;
    try {
        app = await readGitHubScopedApp(broker, "describe", { includeBrokerEntry: true });
    } catch (error) {
        return { status: error instanceof GitHubDirectoryRequestError && error.refusal === "github_app_mismatch"
            ? "github_app_mismatch" as const : "broker_operation_unavailable" as const };
    }
    if (app.githubHost !== expected.githubHost || app.githubAppId !== expected.githubAppId.toString()) {
        return { status: "github_app_mismatch" as const };
    }
    return { status: "ready" as const, app, secrets: { v: 1 as const, broker: { reference: broker, secretHealth: {
        privateKeyConfigured: true, clientSecretConfigured: app.clientSecretConfigured,
        webhookSecretConfigured: app.webhookSecretConfigured,
    } } } satisfies GitHubAppRegistrationSecretsV1 };
}

export type CreateHomeGitHubAppRegistrationResult =
    | GitHubAppRegistrationWriteRefusal
    | Readonly<{ status: "created"; registration: GitHubAppRegistrationView }>
    | Readonly<{ status: GitHubAppManagementRefusal | "github_enterprise_origin_not_approved" | "github_app_already_registered" | "github_app_mismatch" }>;

export async function createGitHubAppRegistration(params: GitHubAppManagementAuthorizationInput & Readonly<{
    registrationId?: string;
    input: Readonly<{
        githubHost: string;
        githubAppId: bigint;
        githubClientId: string;
        githubAppSlug?: string | null;
        githubOwnerId?: bigint | null;
        githubOwnerLogin?: string | null;
        secrets: GitHubAppRegistrationSecretsV1 | GitHubAppBrokerSecretsInput;
    }>;
}>): Promise<CreateHomeGitHubAppRegistrationResult> {
    const suppliedSecrets = params.input.secrets;
    const brokerInput = "v" in suppliedSecrets ? undefined : suppliedSecrets;
    const refusal = brokerInput ? null : readGitHubAppRegistrationWriteRefusal(params.env);
    if (refusal) return refusal;
    if (params.input.githubAppId <= 0n || (params.input.githubOwnerId !== null
        && params.input.githubOwnerId !== undefined && params.input.githubOwnerId <= 0n)) {
        throw new RangeError("GitHub identifiers must be positive");
    }
    const githubHost = normalizeGitHubHost(params.input.githubHost);
    const brokered = brokerInput && await resolveGitHubAppBrokerSecrets(params, brokerInput,
        { githubHost, githubAppId: params.input.githubAppId });
    if (brokered && brokered.status !== "ready") return brokered;
    const secrets = brokered ? brokered.secrets : suppliedSecrets as GitHubAppRegistrationSecretsV1;
    const facts = brokered ? { ...brokered.app, githubOwnerId: BigInt(brokered.app.githubOwnerId) } : params.input;
    const brokerEntryId = brokered ? brokered.app.brokerEntry?.id : undefined;
    return await inTx<CreateHomeGitHubAppRegistrationResult>(async (tx) => {
        const recheckAdmission = await acquireGitHubAppMutationAdmissionInTx(tx, params);
        const authority = await authorizeGitHubAppManagementInTx(tx, params);
        if (authority.status !== "authorized") {
            return { status: authority.status };
        }
        if (!isManagedGitHubHostApprovedByHome(await readHomeGovernancePolicyInTx(tx), githubHost)) {
            return { status: "github_enterprise_origin_not_approved" };
        }
        const id = brokered ? brokered.app.registrationId : params.registrationId ?? randomUUID();
        const row = await tx.gitHubAppRegistration.create({
            data: {
                id,
                ownerTeamId: ownerTeamId(params.owner),
                githubHost,
                githubAppId: params.input.githubAppId,
                githubClientId: normalizeRequiredText(facts.githubClientId, "githubClientId"),
                githubAppSlug: normalizeOptionalText(facts.githubAppSlug),
                githubOwnerId: facts.githubOwnerId ?? null,
                githubOwnerLogin: normalizeOptionalText(facts.githubOwnerLogin),
                config: createGitHubAppRegistrationConfigV1(secrets),
                encryptedSecrets: encryptGitHubAppRegistrationSecretsV1({ registrationId: id, secrets }),
                createdByAccountId: params.actorAccountId,
                ...(brokerEntryId ? { verificationHealth: { v: 1, brokerEntryId } } : {}),
            },
            select: registrationSelect,
        });
        await recheckAdmission();
        await publishGitHubAppOwnerChangedInTx(tx, params.owner, row.id, {
            actorAccountId: params.actorAccountId,
            detail: { action: "github_app.create", summary: { name: gitHubAppAuditName(row) } },
        });
        return { status: "created", registration: projectRegistration(row, secrets) };
    }, { isolationLevel: "Serializable" /* App creation participates in current Home host policy and provider/directory admission. */ }).catch((error: unknown) => {
        const constraint = readPrismaUniqueConstraint(error);
        const fields = constraint?.fields;
        if (constraint?.index === "GitHubAppRegistration_githubHost_githubAppId_key"
            || ((constraint?.modelName === undefined || constraint.modelName === "GitHubAppRegistration") && fields?.length === 2
                && fields.includes("githubHost") && fields.includes("githubAppId"))
            || (brokered && constraint?.modelName === "GitHubAppRegistration")) {
            return { status: "github_app_already_registered" } as const;
        }
        throw error;
    });
}

export async function createHomeGitHubAppRegistration(params: Readonly<{
    actorAccountId: string;
    input: Readonly<{
        githubHost: string;
        githubAppId: bigint;
        githubClientId: string;
        githubAppSlug?: string | null;
        githubOwnerId?: bigint | null;
        githubOwnerLogin?: string | null;
        secrets: GitHubAppRegistrationSecretsV1;
    }>;
}>): Promise<CreateHomeGitHubAppRegistrationResult> {
    return await createGitHubAppRegistration({ ...params, owner: { kind: "home" } });
}

export type ListGitHubAppRegistrationsResult =
    | Readonly<{
        status: "ready";
        registrations: readonly GitHubAppRegistrationView[];
        installations: readonly GitHubAppInstallationAdministrationView[];
    }>
    | Readonly<{ status: GitHubAppManagementRefusal }>;

export async function listGitHubAppRegistrations(
    params: GitHubAppManagementAuthorizationInput & Readonly<{ registrationId?: string }>,
): Promise<ListGitHubAppRegistrationsResult> {
    return await inTx(async (tx) => {
        const authority = await authorizeGitHubAppManagementInTx(tx, params);
        if (authority.status !== "authorized") {
            return { status: authority.status };
        }
        const rows = await tx.gitHubAppRegistration.findMany({
            where: { ownerTeamId: ownerTeamId(params.owner), id: params.registrationId },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: registrationSelect,
        });
        const readInstallationsChunk = (registrationIds: readonly string[]) => tx.gitHubAppInstallation.findMany({
            where: { registrationId: { in: [...registrationIds] } },
            orderBy: [{ registrationId: "asc" }, { id: "asc" }],
            select: {
                ...installationSelect,
                identityProviderInstances: {
                    // The requirement projection must see this owner's own
                    // identity consumers, so a Team-owned App reads its
                    // Team's instances rather than the Home's.
                    where: { ownerTeamId: ownerTeamId(params.owner) },
                    select: {
                        id: true,
                        enabled: true,
                        ownerTeamId: true,
                        connections: {
                            select: {
                                id: true,
                                enabled: true,
                                team: { select: { id: true, name: true } },
                            },
                        },
                    },
                },
                directorySources: {
                    select: {
                        id: true,
                        state: true,
                        team: { select: { id: true, name: true } },
                    },
                },
            },
        });
        const registrationIds = rows.map((row) => row.id);
        const installationChunks = portableQueryChunks({ values: registrationIds, bindingsPerValue: 1, fixedBindings: 4 });
        const installations: Awaited<ReturnType<typeof readInstallationsChunk>> = [];
        for (const idChunk of installationChunks) {
            installations.push(...await readInstallationsChunk(idChunk));
        }
        if (installationChunks.length > 1) {
            installations.sort((left, right) =>
                (left.registrationId < right.registrationId ? -1 : left.registrationId > right.registrationId ? 1 : 0)
                || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
            );
        }
        return {
            status: "ready",
            registrations: rows.map((row) => projectRegistration(row, decryptRegistrationSecrets(row))),
            installations: installations.map((installation) => {
                return {
                    id: installation.id,
                    registrationId: installation.registrationId,
                    githubInstallationId: installation.githubInstallationId,
                    githubOrganizationId: installation.githubOrganizationId,
                    githubOrganizationLogin: installation.githubOrganizationLogin,
                    repositorySelection: installation.repositorySelection,
                    revision: installation.revision,
                    state: installation.state,
                    verifiedPermissions: installation.verifiedPermissions,
                    verifiedEvents: installation.verifiedEvents,
                    suspendedAt: installation.suspendedAt,
                    lastVerifiedAt: installation.lastVerifiedAt,
                    teamConsumers: params.owner.kind === "home"
                        ? projectGitHubAppTeamConsumers(installation)
                        : [],
                    ...projectGitHubAppInstallationRequirements(installation),
                };
            }),
        };
    });
}

export type UpdateHomeGitHubAppRegistrationResult =
    | GitHubAppRegistrationWriteRefusal
    | Readonly<{ status: "updated"; registration: GitHubAppRegistrationView }>
    | Readonly<{ status: "not_found" | GitHubAppManagementRefusal | "github_enterprise_origin_not_approved" | "github_app_mismatch" }>
    | Readonly<{ status: "revision_conflict"; registration: GitHubAppRegistrationView }>;

class GitHubAppWebhookBindingUnavailable extends Error {}

export async function updateGitHubAppRegistration(params: GitHubAppManagementAuthorizationInput & Readonly<{
    registrationId: string;
    expectedRevision: number;
    patch: Readonly<{
        githubClientId?: string;
        githubAppSlug?: string | null;
        githubOwnerLogin?: string | null;
        secrets?: GitHubAppRegistrationSecretReplacementV1 | GitHubAppBrokerSecretsInput;
    }>;
}>): Promise<UpdateHomeGitHubAppRegistrationResult> {
    const suppliedSecrets = params.patch.secrets;
    const brokerInput = suppliedSecrets && "broker" in suppliedSecrets ? suppliedSecrets : undefined;
    const replacement = brokerInput ? undefined : suppliedSecrets as GitHubAppRegistrationSecretReplacementV1 | undefined;
    if (replacement !== undefined) {
        const refusal = readGitHubAppRegistrationWriteRefusal(params.env);
        if (refusal) return refusal;
    }
    let brokered: Extract<Awaited<ReturnType<typeof resolveGitHubAppBrokerSecrets>>, { status: "ready" }> | undefined;
    if (brokerInput) {
        const existing = await db.gitHubAppRegistration.findUnique({
            where: { id: params.registrationId }, select: { ownerTeamId: true, githubHost: true, githubAppId: true },
        });
        if (!existing || !rowHasOwner(existing, params.owner)) return { status: "not_found" };
        const resolved = await resolveGitHubAppBrokerSecrets(params, brokerInput, existing);
        if (resolved.status !== "ready") return resolved;
        if (resolved.app.registrationId !== params.registrationId) return { status: "github_app_mismatch" };
        brokered = resolved;
    }
    const result = await inTx<UpdateHomeGitHubAppRegistrationResult & {
        previousBrokerReference?: ManagedGitHubAppBrokerReferenceV1;
    }>(async (tx) => {
        const recheckAdmission = await acquireGitHubAppMutationAdmissionInTx(tx, params);
        const authority = await authorizeGitHubAppManagementInTx(tx, params);
        if (authority.status !== "authorized") {
            return { status: authority.status };
        }
        const current = await tx.gitHubAppRegistration.findUnique({
            where: { id: params.registrationId },
            select: registrationSelect,
        });
        if (!current || !rowHasOwner(current, params.owner)) return { status: "not_found" };
        if (!isManagedGitHubHostApprovedByHome(await readHomeGovernancePolicyInTx(tx), current.githubHost)) {
            return { status: "github_enterprise_origin_not_approved" };
        }
        const currentSecrets = decryptRegistrationSecrets(current);
        if (current.revision !== params.expectedRevision) {
            return { status: "revision_conflict", registration: projectRegistration(current, currentSecrets) };
        }
        const githubClientId = brokered ? brokered.app.githubClientId : params.patch.githubClientId === undefined
            ? current.githubClientId : normalizeRequiredText(params.patch.githubClientId, "githubClientId");
        const securityEffective = githubClientId !== current.githubClientId || params.patch.secrets !== undefined;
        if (replacement && currentSecrets.broker) return { status: "broker_operation_unavailable" };
        const brokerEntry = brokered?.app.brokerEntry;
        const previousBrokerEntryId = readVerificationBrokerEntryId(current.verificationHealth);
        const previousReference = currentSecrets.broker?.reference;
        const nextReference = brokerInput?.broker;
        const sameBroker = previousReference !== undefined && nextReference !== undefined
            && previousReference.homeId === nextReference.homeId && previousReference.brokerId === nextReference.brokerId;
        if (previousReference && nextReference && !sameBroker) return { status: "github_app_mismatch" };
        const freshReference = sameBroker && previousReference.entryDigest !== nextReference.entryDigest;
        if (freshReference && (brokerEntry?.replacement !== false || brokerEntry.id === previousBrokerEntryId)) {
            return { status: "github_app_mismatch" };
        }
        const keepVerification = current.state === "verified" && githubClientId === current.githubClientId
            && brokerEntry && previousBrokerEntryId !== undefined && brokerEntry.id !== previousBrokerEntryId
            && (freshReference || (brokerEntry.replacement && previousReference && nextReference
                && sameGitHubAppBrokerReference(previousReference, nextReference)));
        const nextSecrets = brokered ? brokered.secrets : replacement === undefined
            ? currentSecrets
            : applyGitHubAppSecretReplacementV1(currentSecrets, replacement);
        const updated = await tx.gitHubAppRegistration.updateMany({
            where: {
                id: params.registrationId,
                ownerTeamId: ownerTeamId(params.owner),
                revision: params.expectedRevision,
            },
            data: {
                revision: { increment: 1 },
                ...(securityEffective ? {
                    securityRevision: { increment: 1 },
                    ...(keepVerification ? {} : { state: "draft" }),
                    verificationHealth: brokerEntry ? {
                        v: 1, ...(keepVerification ? { status: "verified" } : {}), brokerEntryId: brokerEntry.id,
                    } : getActivePrismaRuntime().DbNull,
                } : {}),
                githubClientId,
                ...(params.patch.githubAppSlug === undefined
                    ? {} : { githubAppSlug: normalizeOptionalText(params.patch.githubAppSlug) }),
                ...(params.patch.githubOwnerLogin === undefined
                    ? {} : { githubOwnerLogin: normalizeOptionalText(params.patch.githubOwnerLogin) }),
                ...(params.patch.secrets === undefined ? {} : {
                    config: createGitHubAppRegistrationConfigV1(nextSecrets),
                    encryptedSecrets: encryptGitHubAppRegistrationSecretsV1({
                        registrationId: params.registrationId,
                        secrets: nextSecrets,
                    }),
                }),
            },
        });
        const latest = await tx.gitHubAppRegistration.findUniqueOrThrow({
            where: { id: params.registrationId },
            select: registrationSelect,
        });
        const latestSecrets = updated.count === 0 ? decryptRegistrationSecrets(latest) : nextSecrets;
        if (updated.count === 1) {
            await recheckAdmission();
            if (params.owner.kind === "home" && (brokered || replacement?.webhookSecret)) {
                const configuredApp = readHomeGithubAppConfiguration(await readHomeConfigEnvInTx(tx, params.env));
                if (configuredApp?.registrationId === params.registrationId) {
                    const sharedGithub = readSharedGitHubWebhookVerifierReferenceV1(nextSecrets);
                    const replacesSharedGithub = freshReference ? readSharedGitHubWebhookVerifierReferenceV1(currentSecrets) : undefined;
                    if (brokered && !sharedGithub) {
                        throw new GitHubAppWebhookBindingUnavailable();
                    }
                    const route = await resolveSignedSharedWebhookRouteInTxV1(tx, {
                        opaqueRouteId: configuredApp.opaqueRouteId,
                        contribution: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1,
                        verifierKind: "github_hmac_sha256_v1",
                        ...(sharedGithub ? { sharedGithub } : { configuredSecret: replacement?.webhookSecret ?? undefined }),
                        ...(replacesSharedGithub ? { replacesSharedGithub } : {}),
                    });
                    if (brokered && !route) throw new GitHubAppWebhookBindingUnavailable();
                }
            }
            await publishGitHubAppOwnerChangedInTx(tx, params.owner, params.registrationId, {
                actorAccountId: params.actorAccountId,
                detail: {
                    action: "github_app.update",
                    summary: { name: gitHubAppAuditName(latest), secretsReplaced: params.patch.secrets !== undefined },
                },
            });
        }
        return updated.count === 0
            ? { status: "revision_conflict", registration: projectRegistration(latest, latestSecrets) }
            : { status: "updated", registration: projectRegistration(latest, latestSecrets),
                ...(freshReference ? { previousBrokerReference: previousReference } : {}) };
    }, { isolationLevel: "Serializable" /* App configuration participates in current Home host policy and provider/directory admission. */ }).catch((error: unknown) => {
        if (error instanceof GitHubAppWebhookBindingUnavailable) {
            return { status: "broker_operation_unavailable", previousBrokerReference: undefined } as const;
        }
        throw error;
    });
    const { previousBrokerReference, ...outcome } = result;
    if (previousBrokerReference) {
        await withdrawHomeBrokerCredential(previousBrokerReference, new AbortController().signal);
    }
    return outcome;
}

export async function updateHomeGitHubAppRegistration(
    params: Omit<Parameters<typeof updateGitHubAppRegistration>[0], "owner">,
): Promise<UpdateHomeGitHubAppRegistrationResult> {
    return await updateGitHubAppRegistration({ ...params, owner: { kind: "home" } });
}

export type GitHubAppRegistrationRuntimeResult =
    | Readonly<{
        status: "resolved";
        runtime: Readonly<{
            registration: GitHubAppRegistrationView;
            secrets: GitHubAppRegistrationSecretsV1;
        }>;
    }>
    | Readonly<{ status: "not_found" | "invalid" }>;

export async function readGitHubAppRegistrationRuntime(
    registrationId: string,
): Promise<GitHubAppRegistrationRuntimeResult> {
    const row = await db.gitHubAppRegistration.findUnique({
        where: { id: registrationId },
        select: registrationSelect,
    });
    if (!row) return { status: "not_found" };
    try {
        const secrets = decryptRegistrationSecrets(row);
        return {
            status: "resolved",
            runtime: {
                registration: projectRegistration(row, secrets),
                secrets,
            },
        };
    } catch {
        return { status: "invalid" };
    }
}

export interface GitHubAppInstallationView {
    id: string;
    registrationId: string;
    githubInstallationId: bigint;
    githubOrganizationId: bigint;
    githubOrganizationLogin: string;
    repositorySelection: string;
    revision: number;
    state: string;
    verifiedPermissions: unknown;
    verifiedEvents: unknown;
    suspendedAt: Date | null;
    lastVerifiedAt: Date | null;
}

/** One App installation authorization for credential issuance and requester discovery. */
async function admitGitHubAppInstallationInTx(tx: Tx, params: Readonly<{
    requesterAccountId: string; installationId: string; purpose: 'channels' | 'clone';
}>) {
    const installation = await tx.gitHubAppInstallation.findUnique({
        where: { id: params.installationId },
        select: { githubInstallationId: true, githubOrganizationLogin: true, state: true, suspendedAt: true,
            registration: { select: registrationSelect } },
    });
    const registration = installation?.registration;
    const teamId = registration?.ownerTeamId;
    let teamAdministrator = false;
    if (!installation || !registration || params.purpose === 'channels' && !teamId) {
        return { ok: false, code: 'github_installation_unavailable' } as const;
    }
    if (teamId) {
        const members = await resolveTeamMembershipContextsInTx(tx, { where: { teamId, accountId: params.requesterAccountId } });
        const member = members.find(candidate => candidate.effective);
        if (!member) return { ok: false, code: 'github_installation_unavailable' } as const;
        if (!isSeatedTeamRole(member.role)) return { ok: false, code: 'team_seat_required' } as const;
        teamAdministrator = member.role === 'owner' || member.role === 'admin';
    } else {
        const requester = await readHomeGovernanceAccountInTx(tx, params.requesterAccountId);
        if (requester?.status !== 'active') return { ok: false, code: 'github_installation_unavailable' } as const;
    }
    if (installation.suspendedAt || installation.state === 'suspended') {
        return { ok: false, code: 'github_installation_suspended' } as const;
    }
    if (installation.state !== 'verified' || registration.state !== 'verified'
        || registration.githubHost !== 'https://github.com' || !registration.githubAppSlug) {
        return { ok: false, code: 'github_installation_unavailable' } as const;
    }
    const { privateKey } = decryptRegistrationSecrets(registration);
    if (!privateKey) return { ok: false, code: 'github_installation_unavailable' } as const;
    const { policy } = await resolveManagedIdentityNetworkPolicyInTx(tx, { env: process.env, timeoutSeconds: 30 });
    return { ok: true, installation, registration, teamId, teamAdministrator, privateKey, policy,
        botLogin: `${registration.githubAppSlug}[bot]` } as const;
}

/** The github.com users this Account proved to be when it linked them; another GitHub host has its own ids. */
async function readLinkedGitHubUserIdsInTx(tx: Tx, accountIds: readonly string[]): Promise<readonly number[]> {
    const identities: Array<{ provider: string; providerUserId: string }> = [];
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        identities.push(...await tx.accountIdentity.findMany({
            where: { accountId: { in: [...ids] }, account: { status: 'active' } },
            select: { provider: true, providerUserId: true },
        }));
    }
    const providers = new Set<string>();
    for (const ids of portableQueryChunks({
        values: [...new Set(identities.map(identity => identity.provider))], bindingsPerValue: 1, fixedBindings: 2,
    })) {
        const managed = await tx.identityProviderInstance.findMany({
            where: { id: { in: [...ids] }, kind: 'github_app_identity',
                githubAppInstallation: { registration: { githubHost: 'https://github.com' } } },
            select: { id: true },
        });
        for (const provider of managed) providers.add(provider.id);
    }
    if (!resolveGitHubApiUserEndpoint(process.env).operatorConfigured) providers.add('github');
    return [...new Set(identities.filter(identity => providers.has(identity.provider))
        .map(identity => Number(identity.providerUserId)).filter(id => Number.isSafeInteger(id) && id > 0))];
}

/**
 * The one answer to whether a person may have a repository the App covers, for its name and for its
 * token alike. Private code needs current GitHub access from the requester or from the person
 * who selected the repository on a Project the requester can currently access.
 */
async function mayRequesterReadGitHubRepository(params: Readonly<{
    octokit: Octokit; githubUserIds: readonly number[];
    projectRequester?: Readonly<{ accountId: string; authentication: Partial<TeamOperationAuthenticationContext> }>;
    repository: Readonly<{ full_name: string; private: boolean }>; signal: AbortSignal;
}>): Promise<boolean> {
    if (!params.repository.private) return true;
    const { octokit, repository, signal, projectRequester } = params;
    const lookup = { octokit, nameWithOwner: repository.full_name, signal };
    if (await canGitHubUserReadRepository({ ...lookup, githubUserIds: params.githubUserIds })) return true;
    if (!projectRequester) return false;
    const identity = normalizeScmHostingRepositoryIdentity({ kind: 'github', deployment: 'https://github.com',
        repository: repository.full_name });
    if (!identity) return false;
    const setterUserIds = await inReadSnapshot(async tx => {
        const setters = await readAdmittedProjectRepositorySetterAccountIdsInTx(tx, projectRequester.accountId,
            identity, projectRequester.authentication);
        return readLinkedGitHubUserIdsInTx(tx, setters);
    });
    const previouslyChecked = new Set(params.githubUserIds);
    return await canGitHubUserReadRepository({ ...lookup,
        githubUserIds: setterUserIds.filter(userId => !previouslyChecked.has(userId)) });
}

/**
 * Requester-visible Code directory; installation authority is the credential owner's admission. Whoever
 * manages the App sees every repository it covers. Everybody else sees the public ones, and a private one
 * when they look it up by its full name: GitHub has no single question for "all this person can read".
 */
export async function listGitHubAppCloneSources(params: Readonly<{
    requesterAccountId: string; authentication: Partial<TeamOperationAuthenticationContext>;
    input: ManagedGitHubAppCloneSourcesInputV1; signal: AbortSignal;
}>) {
    params.signal.throwIfAborted();
    if (params.input.kind === 'installations') {
        return await inReadSnapshot(async tx => {
            const requester = await readHomeGovernanceAccountInTx(tx, params.requesterAccountId);
            if (requester?.status !== 'active') return { kind: 'installations' as const, installations: [] };
            const memberships = await resolveTeamMembershipContextsInTx(tx, {
                where: { accountId: params.requesterAccountId },
            });
            const teamIds = memberships.filter(member => member.effective && isSeatedTeamRole(member.role))
                .map(member => member.teamId);
            const select = { id: true, ownerTeamId: true, githubAppSlug: true } as const;
            const where = { state: 'verified', githubHost: 'https://github.com' } as const;
            const homeRegistrations = await tx.gitHubAppRegistration.findMany({
                where: { ...where, ownerTeamId: null }, select,
            });
            const teamRegistrations: typeof homeRegistrations = [];
            for (const teamIdChunk of portableQueryChunks({ values: [...new Set(teamIds)], bindingsPerValue: 1, fixedBindings: 4 })) {
                teamRegistrations.push(...await tx.gitHubAppRegistration.findMany({
                    where: { ...where, ownerTeamId: { in: [...teamIdChunk] } }, select,
                }));
            }
            const registrations = [...homeRegistrations, ...teamRegistrations].filter(row => !!row.githubAppSlug);
            if (registrations.length === 0) return { kind: 'installations' as const, installations: [] };
            const registrationById = new Map(registrations.map(row => [row.id, row]));
            const regChunks = portableQueryChunks({ values: registrations.map(row => row.id), bindingsPerValue: 1, fixedBindings: 4 });
            const rows: Array<{ id: string; registrationId: string; githubOrganizationLogin: string }> = [];
            for (const regChunk of regChunks) {
                rows.push(...await tx.gitHubAppInstallation.findMany({
                    where: { registrationId: { in: [...regChunk] }, state: 'verified', suspendedAt: null },
                    select: { id: true, registrationId: true, githubOrganizationLogin: true },
                    orderBy: { id: 'asc' },
                }));
            }
            if (regChunks.length > 1) {
                rows.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
            }
            return { kind: 'installations' as const, installations: rows.map(row => {
                const registration = registrationById.get(row.registrationId)!;
                return { id: row.id, owner: registration.ownerTeamId
                    ? { kind: 'team' as const, teamId: registration.ownerTeamId }
                    : { kind: 'home' as const },
                    githubOrganizationLogin: row.githubOrganizationLogin,
                    githubAppSlug: registration.githubAppSlug! };
            }) };
        });
    }
    const { installationId } = params.input;
    const admission = await inReadSnapshot(async tx => {
        const admitted = await admitGitHubAppInstallationInTx(tx, {
            requesterAccountId: params.requesterAccountId, installationId, purpose: 'clone',
        });
        if (!admitted.ok) return admitted;
        const management = await authorizeGitHubAppManagementInTx(tx, { ...params.authentication,
            actorAccountId: params.requesterAccountId,
            owner: admitted.teamId ? { kind: 'team', teamId: admitted.teamId } : { kind: 'home' } }, 'view');
        return { ...admitted, managesApp: management.status === 'authorized',
            githubUserIds: await readLinkedGitHubUserIdsInTx(tx, [params.requesterAccountId]) };
    });
    if (!admission.ok) return admission;
    let client;
    try {
        client = await createPurposeNarrowedGitHubInstallationOctokit({
            githubHost: admission.registration.githubHost, githubAppId: admission.registration.githubAppId,
            githubInstallationId: admission.installation.githubInstallationId, privateKey: admission.privateKey,
            networkPolicy: admission.policy, permissions: { metadata: 'read' }, signal: params.signal,
        });
    } catch (error) {
        params.signal.throwIfAborted();
        return { ok: false as const, code: 'github_credential_unavailable' as const };
    }
    if (!client) return { ok: false as const, code: 'github_credential_unavailable' as const };
    try {
        const pageSize = 100;
        const requestedPage = params.input.page ?? 1;
        const search = params.input.search?.toLocaleLowerCase();
        const repositories: Array<{ id: number; nameWithOwner: string; defaultBranch: string | null; private: boolean }> = [];
        const filtered = !!search || !admission.managesApp;
        const start = (requestedPage - 1) * pageSize;
        let githubPage = filtered ? 1 : requestedPage;
        pages: for (;;) {
            params.signal.throwIfAborted();
            const response = await client.octokit.request('GET /installation/repositories', {
                per_page: pageSize, page: githubPage, headers: { accept: 'application/vnd.github+json' },
                request: { signal: params.signal },
            });
            const data = response.data;
            if (!data || !Array.isArray(data.repositories)) return { ok: false as const, code: 'github_credential_unavailable' as const };
            for (const repository of data.repositories) {
                if (!Number.isSafeInteger(repository.id) || repository.id <= 0
                    || typeof repository.full_name !== 'string' || typeof repository.private !== 'boolean') {
                    return { ok: false as const, code: 'github_credential_unavailable' as const };
                }
                const name = repository.full_name.toLocaleLowerCase();
                if (search && !name.includes(search)) continue;
                if (!admission.managesApp && repository.private && (name !== search
                    || !await mayRequesterReadGitHubRepository({ octokit: client.octokit,
                        githubUserIds: admission.githubUserIds, repository, signal: params.signal,
                        projectRequester: { accountId: params.requesterAccountId, authentication: params.authentication },
                    }))) continue;
                repositories.push({ id: repository.id, nameWithOwner: repository.full_name,
                    defaultBranch: typeof repository.default_branch === 'string' ? repository.default_branch : null,
                    private: repository.private });
                if (filtered && repositories.length > start + pageSize) break pages;
            }
            if (!filtered) return { kind: 'repositories' as const, repositories,
                nextPage: data.repositories.length === pageSize ? requestedPage + 1 : null };
            if (data.repositories.length < pageSize) break;
            githubPage += 1;
        }
        return { kind: 'repositories' as const, repositories: repositories.slice(start, start + pageSize),
            nextPage: repositories.length > start + pageSize ? requestedPage + 1 : null };
    } catch (error) {
        params.signal.throwIfAborted();
        return { ok: false as const, code: 'github_credential_unavailable' as const };
    } finally {
        await client.close().catch(() => undefined);
    }
}

type GitHubRepositoryCredentialResult = Readonly<{ ok: true; credential: GitHubChannelRepositoryCredentialV1 }>
    | Readonly<{ ok: false; code: GitHubChannelRepositoryCredentialRefusalV1 & GitHubAppCloneCredentialRefusalV1 }>;

/**
 * Decides requester and installation access once at repository-token issuance, for clones and chats alike:
 * the requester can read the repository. A chat belongs to the Account that connected it and asks in its
 * name, so a chat a Team administrator connected is already their yes to that one repository.
 */
async function issueGitHubRepositoryCredential(params: Readonly<{
    requesterAccountId: string;
    machineId: string;
    installationId: string;
    repositoryId: bigint | number;
    purpose: 'channels' | 'clone';
    authentication?: Partial<TeamOperationAuthenticationContext>;
    signal: AbortSignal;
}>): Promise<GitHubRepositoryCredentialResult> {
    params.signal.throwIfAborted();
    const admission = await inReadSnapshot(async tx => {
        const admitted = await admitGitHubAppInstallationInTx(tx, params);
        return admitted.ok ? { ...admitted,
            githubUserIds: await readLinkedGitHubUserIdsInTx(tx, [params.requesterAccountId]) } : admitted;
    });
    if (!admission.ok) return admission;
    const { installation, registration, teamId, teamAdministrator, privateKey, policy, botLogin, githubUserIds } = admission;
    params.signal.throwIfAborted();
    let client;
    try {
        // GitHub checks repository membership as part of this restricted mint.
        client = await createPurposeNarrowedGitHubInstallationOctokit({
            githubHost: registration.githubHost, githubAppId: registration.githubAppId,
            githubInstallationId: installation.githubInstallationId, repositoryId: params.repositoryId,
            purpose: params.purpose,
            privateKey, networkPolicy: policy, signal: params.signal,
        });
    } catch (error) {
        params.signal.throwIfAborted();
        return { ok: false, code: readGitHubHttpStatus(error) === 422 ? 'github_repository_unavailable' : 'github_credential_unavailable' };
    }
    if (!client) return { ok: false, code: 'github_credential_unavailable' };
    try {
        if (params.purpose === 'clone' || !teamAdministrator) {
            try {
                const { data } = await client.octokit.request('GET /installation/repositories', {
                    per_page: 1, page: 1, headers: { accept: 'application/vnd.github+json' }, request: { signal: params.signal } });
                const repository = data.repositories.find(row => row.id === Number(params.repositoryId));
                if (!repository) return { ok: false, code: 'github_repository_unavailable' };
                if (!await mayRequesterReadGitHubRepository({ octokit: client.octokit, githubUserIds, repository,
                    signal: params.signal, ...(params.purpose === 'clone' ? { projectRequester: {
                        accountId: params.requesterAccountId, authentication: params.authentication ?? {},
                    } } : {}),
                })) {
                    return { ok: false, code: 'github_account_access_required' };
                }
            } catch {
                params.signal.throwIfAborted();
                return { ok: false, code: 'github_credential_unavailable' };
            }
        }
        await inTx(tx => recordHomeAdministrationEventInTx(tx, {
            actor: { kind: 'account', accountId: params.requesterAccountId },
            target: { kind: 'github_app', id: registration.id },
            detail: {
                action: 'github_app.installation.token_issue',
                summary: { name: gitHubAppAuditName(registration), ...(teamId ? { teamId } : {}), installationId: params.installationId,
                    repositoryId: String(params.repositoryId), machineId: params.machineId },
            },
        }));
        params.signal.throwIfAborted();
        return { ok: true, credential: { token: client.token, expiresAtMs: client.expiresAtMs, botLogin,
            githubInstallationId: String(installation.githubInstallationId) } };
    } finally {
        await client.close().catch(() => undefined);
    }
}

/** Chats use a Team App's Issues/Pull requests access to one GitHub repository. */
export function issueGitHubChannelRepositoryCredential(params: Readonly<{
    requesterAccountId: string; machineId: string; installationId: string;
    repositoryId: bigint | number; signal: AbortSignal;
}>) {
    return issueGitHubRepositoryCredential({ ...params, purpose: 'channels' });
}

/** Clone credentials grant only Contents read to one GitHub repository. */
export function issueGitHubAppCloneCredential(params: Readonly<{
    requesterAccountId: string; machineId: string; installationId: string;
    repositoryId: bigint | number; signal: AbortSignal;
    authentication?: Partial<TeamOperationAuthenticationContext>;
}>) {
    return issueGitHubRepositoryCredential({ ...params, purpose: 'clone' });
}

export interface GitHubAppInstallationAdministrationView extends GitHubAppInstallationView {
    teamConsumers: readonly ManagedGitHubAppTeamConsumerV1[];
    requirements: ReturnType<typeof projectGitHubAppInstallationRequirementsV1>;
    prospectiveRequirements: ReturnType<typeof projectGitHubAppInstallationRequirementsV1>;
}

/**
 * Current access comes from enabled sign-in consumers and claimable directory sources.
 * Setup/repair also includes disabled providers and paused sources: their grants must exist
 * before they can be enabled or resumed. Both projections use the readiness owner's union.
 * A Home provider needs no Team connection; a Team provider serves enabled connections only.
 */
function projectGitHubAppInstallationRequirements(input: Readonly<{
    verifiedPermissions: unknown;
    verifiedEvents: unknown;
    identityProviderInstances: readonly Readonly<{
        enabled: boolean;
        ownerTeamId: string | null;
        connections: readonly Readonly<{ enabled: boolean }>[];
    }>[];
    directorySources: readonly Readonly<{ state: TeamDirectorySourceState }>[];
}>) {
    const currentPurposes: GitHubAppConsumerPurposeV1[] = [];
    const prospectivePurposes: GitHubAppConsumerPurposeV1[] = [];
    for (const provider of input.identityProviderInstances) {
        const purpose = { kind: "identity", requiresOrganizationEvidence: true } as const;
        prospectivePurposes.push(purpose);
        if (provider.enabled && (provider.ownerTeamId === null || provider.connections.some(connection => connection.enabled))) {
            currentPurposes.push(purpose);
        }
    }
    for (const source of input.directorySources) {
        const purpose = { kind: "directorySync" } as const;
        prospectivePurposes.push(purpose);
        if (source.state !== "paused") currentPurposes.push(purpose);
    }
    let permissions: Readonly<Record<string, "read" | "write">>;
    try {
        permissions = parseGitHubPermissionsV1(input.verifiedPermissions);
    } catch {
        permissions = {};
    }
    const events = Array.isArray(input.verifiedEvents)
        ? input.verifiedEvents.filter((event): event is string => typeof event === "string")
        : [];
    return {
        requirements: projectGitHubAppInstallationRequirementsV1({ purposes: currentPurposes, permissions, events }),
        prospectiveRequirements: projectGitHubAppInstallationRequirementsV1({ purposes: prospectivePurposes, permissions, events }),
    };
}

function projectGitHubAppTeamConsumers(input: Readonly<{
    identityProviderInstances: readonly Readonly<{
        id: string;
        connections: readonly Readonly<{
            id: string;
            enabled: boolean;
            team: Readonly<{ id: string; name: string }> | null;
        }>[];
    }>[];
    directorySources: readonly Readonly<{
        id: string;
        state: "initializing" | "active" | "paused" | "needs_attention";
        team: Readonly<{ id: string; name: string }>;
    }>[];
}>): readonly ManagedGitHubAppTeamConsumerV1[] {
    const consumers: ManagedGitHubAppTeamConsumerV1[] = [
        ...input.identityProviderInstances.flatMap((provider) => provider.connections.flatMap((connection) => connection.team === null ? [] : [{
            team: connection.team,
            binding: {
                kind: "identity_connection" as const,
                id: connection.id,
                providerInstanceId: provider.id,
                enabled: connection.enabled,
            },
        }])),
        ...input.directorySources.map((source) => ({
            team: source.team,
            binding: {
                kind: "directory_source" as const,
                id: source.id,
                state: source.state,
            },
        })),
    ];
    return consumers.sort((left, right) => left.team.name.localeCompare(right.team.name)
        || left.team.id.localeCompare(right.team.id)
        || left.binding.kind.localeCompare(right.binding.kind)
        || left.binding.id.localeCompare(right.binding.id));
}

const installationSelect = {
    id: true,
    registrationId: true,
    githubInstallationId: true,
    githubOrganizationId: true,
    githubOrganizationLogin: true,
    repositorySelection: true,
    revision: true,
    state: true,
    verifiedPermissions: true,
    verifiedEvents: true,
    suspendedAt: true,
    lastVerifiedAt: true,
} as const;

export type VerifyHomeGitHubAppInstallationResult =
    | Readonly<{
        status: "verified";
        registration: GitHubAppRegistrationView;
        installation: GitHubAppInstallationView;
    }>
    | Readonly<{
        status: GitHubAppManagementRefusal | "not_found" | "registration_revision_conflict" | "github_enterprise_origin_not_approved";
    }>
    | Readonly<{ status: "installation_revision_conflict"; currentRevision: number | null }>
    | Readonly<{ status:
        | "github_installation_evidence_invalid"
        | "github_app_mismatch"
        | "github_installation_mismatch"
        | "github_organization_mismatch"
        | "github_permission_missing"
        | "github_administrator_identity_required"
        | "github_administrator_mismatch"
        | "github_administrator_evidence_unavailable"
        | "github_network_policy_changed" }>;

export type BeginGitHubAppInstallationVerificationResult =
    | Readonly<{ status: "ready"; authorizeUrl: string; attemptId: string }>
    | Readonly<{
        status: GitHubAppManagementRefusal | "not_found" | "registration_revision_conflict" | "github_enterprise_origin_not_approved";
    }>
    | Readonly<{ status: "github_app_not_configured" | "github_network_policy_changed" | "broker_operation_unavailable" }>;

export type GitHubAppInstallationVerificationBinding = Readonly<{
    owner: ProviderCatalogContext;
    registrationId: string;
    registrationRevision: number;
    registrationSecurityRevision: number;
    installationRevision: number;
    networkPolicyFingerprint: string;
    githubInstallationId: string;
    githubOrganizationId: string;
}>;

export type ResolveGitHubAppInstallationVerificationOAuthResult =
    | Readonly<{ status: "ready"; provider: OAuthFlowProvider }>
    | Readonly<{
        status: GitHubAppManagementRefusal | "not_found" | "registration_revision_conflict" | "github_enterprise_origin_not_approved";
    }>
    | Readonly<{ status: "github_app_not_configured" | "github_network_policy_changed" }>;

function parsePositiveDecimalBigInt(value: string): bigint | null {
    return /^[1-9][0-9]*$/.test(value) ? BigInt(value) : null;
}

export async function resolveGitHubAppInstallationVerificationOAuth(
    params: Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        binding: GitHubAppInstallationVerificationBinding;
        env: NodeJS.ProcessEnv;
    }>,
): Promise<ResolveGitHubAppInstallationVerificationOAuthResult> {
    const publicServerUrl = resolveConfiguredPublicServerUrl(params.env);
    if (!publicServerUrl) return { status: "github_app_not_configured" };
    const prepared = await inTx(async (tx) => {
        const authority = await authorizeGitHubAppManagementInTx(tx, { ...params, owner: params.binding.owner });
        if (authority.status !== "authorized") return { status: authority.status };
        const registration = await tx.gitHubAppRegistration.findUnique({
            where: { id: params.binding.registrationId },
            select: registrationSelect,
        });
        if (!registration || !rowHasOwner(registration, params.binding.owner)) return { status: "not_found" as const };
        if (!isManagedGitHubHostApprovedByHome(await readHomeGovernancePolicyInTx(tx), registration.githubHost)) {
            return { status: "github_enterprise_origin_not_approved" as const };
        }
        if (registration.revision !== params.binding.registrationRevision
            || registration.securityRevision !== params.binding.registrationSecurityRevision) {
            return { status: "registration_revision_conflict" as const };
        }
        const network = await resolveManagedIdentityNetworkPolicyInTx(tx, {
            env: params.env,
            timeoutSeconds: 30,
        });
        if (network.fingerprint !== params.binding.networkPolicyFingerprint) {
            return { status: "github_network_policy_changed" as const };
        }
        const secrets = decryptRegistrationSecrets(registration);
        const signIn = readGitHubAppUserSignIn(secrets, {
            purpose: "managed-identity", githubHost: registration.githubHost,
            returnUrl: managedGitHubAppUserAuthorizationCallbackUrl(publicServerUrl),
        });
        if (!signIn || !readGitHubAppAccess(secrets)) {
            return { status: "github_app_not_configured" as const };
        }
        return { status: "ready" as const, registration, signIn, network };
    });
    if (prepared.status !== "ready") return prepared;
    return {
        status: "ready",
        provider: createManagedGitHubUserOAuthProvider({
            providerId: MANAGED_GITHUB_APP_CALLBACK_PROVIDER_ID,
            githubHost: prepared.registration.githubHost,
            clientId: prepared.registration.githubClientId,
            ...prepared.signIn,
            redirectUrl: managedGitHubAppUserAuthorizationCallbackUrl(publicServerUrl),
            networkPolicy: prepared.network.policy,
        }),
    };
}

export async function beginGitHubAppInstallationVerification(params: GitHubAppManagementAuthorizationInput & Readonly<{
    registrationId: string;
    expectedRegistrationRevision: number;
    expectedInstallationRevision: number;
    githubInstallationId: bigint;
    githubOrganizationId: bigint;
    env: NodeJS.ProcessEnv;
}>): Promise<BeginGitHubAppInstallationVerificationResult> {
    if (params.githubInstallationId <= 0n || params.githubOrganizationId <= 0n) {
        throw new RangeError("GitHub identifiers must be positive");
    }
    const publicServerUrl = resolveConfiguredPublicServerUrl(params.env);
    if (!publicServerUrl) return { status: "github_app_not_configured" };
    const prepared = await inTx(async (tx) => {
        const authority = await authorizeGitHubAppManagementInTx(tx, params);
        if (authority.status !== "authorized") return { status: authority.status };
        const registration = await tx.gitHubAppRegistration.findUnique({
            where: { id: params.registrationId },
            select: registrationSelect,
        });
        if (!registration || !rowHasOwner(registration, params.owner)) return { status: "not_found" as const };
        if (!isManagedGitHubHostApprovedByHome(await readHomeGovernancePolicyInTx(tx), registration.githubHost)) {
            return { status: "github_enterprise_origin_not_approved" as const };
        }
        if (registration.revision !== params.expectedRegistrationRevision) {
            return { status: "registration_revision_conflict" as const };
        }
        const secrets = decryptRegistrationSecrets(registration);
        const signIn = readGitHubAppUserSignIn(secrets, {
            purpose: "managed-identity", githubHost: registration.githubHost,
            returnUrl: managedGitHubAppUserAuthorizationCallbackUrl(publicServerUrl),
        });
        if (!signIn || !readGitHubAppAccess(secrets)) {
            return { status: "github_app_not_configured" as const };
        }
        const network = await resolveManagedIdentityNetworkPolicyInTx(tx, {
            env: params.env,
            timeoutSeconds: 30,
        });
        return { status: "ready" as const, registration, signIn, network };
    });
    if (prepared.status !== "ready") return prepared;

    // The signed attempt's closed purpose dispatches this flow on the App's
    // registered callback before ordinary provider resolution.
    const provider = createManagedGitHubUserOAuthProvider({
        providerId: MANAGED_GITHUB_APP_CALLBACK_PROVIDER_ID,
        githubHost: prepared.registration.githubHost,
        clientId: prepared.registration.githubClientId,
        ...prepared.signIn,
        redirectUrl: managedGitHubAppUserAuthorizationCallbackUrl(publicServerUrl),
        networkPolicy: prepared.network.policy,
    });
    const authentication = projectGitHubAppManagementAuthenticationV1(params);
    const attempt = await createExternalAuthorizeAttempt({
        flow: "connect",
        purpose: "github_app_installation_verification",
        providerId: MANAGED_GITHUB_APP_CALLBACK_PROVIDER_ID,
        provider,
        env: params.env,
        userId: params.actorAccountId,
        githubAppInstallationVerification: {
            owner: params.owner,
            registrationId: params.registrationId,
            registrationRevision: prepared.registration.revision,
            registrationSecurityRevision: prepared.registration.securityRevision,
            installationRevision: params.expectedInstallationRevision,
            networkPolicyFingerprint: prepared.network.fingerprint,
            githubInstallationId: params.githubInstallationId.toString(),
            githubOrganizationId: params.githubOrganizationId.toString(),
            ...(authentication ? { authentication } : {}),
        },
    }).catch((error: unknown) => {
        if (error instanceof BrokerOAuthStartError) return "broker_operation_unavailable" as const;
        throw error;
    });
    if (attempt === "broker_operation_unavailable") return { status: attempt };
    return attempt
        ? { status: "ready", authorizeUrl: attempt.url, attemptId: attempt.attemptId }
        : { status: "github_app_not_configured" };
}

type GitHubAdministratorProfile = Readonly<{
    githubUserId: bigint;
    githubUserLogin: string;
}>;

async function proveGitHubInstallationAdministrator(params: Parameters<typeof readGitHubAppInstallationEvidence>[0] & Readonly<{
    githubOrganizationId: bigint;
    administrator: GitHubAdministratorProfile;
}>) {
    let observed: Awaited<ReturnType<typeof readGitHubAppInstallationEvidence>>;
    try {
        observed = await readGitHubAppInstallationEvidence(params);
    } catch {
        return { ok: false, code: "github_installation_evidence_invalid" } as const;
    }
    const evidence = validateGitHubAppInstallationEvidenceV1({
        expected: {
            githubAppId: params.githubAppId,
            githubInstallationId: params.githubInstallationId,
            githubOrganizationId: params.githubOrganizationId,
            requiredPermissions: { members: "read" },
        },
        observed,
    });
    if (!evidence.ok) return evidence;
    const administrator = await verifyGitHubOrganizationAdministrator({
        ...params,
        ...params.administrator,
        githubOrganizationLogin: evidence.value.githubOrganizationLogin,
    });
    return administrator.ok ? evidence : administrator;
}

async function verifyGitHubAppInstallationWithAdministrator(params: GitHubAppManagementAuthorizationInput & Readonly<{
    registrationId: string;
    expectedRegistrationRevision: number;
    expectedRegistrationSecurityRevision?: number;
    expectedInstallationRevision: number;
    expectedNetworkPolicyFingerprint?: string;
    githubInstallationId: bigint;
    githubOrganizationId: bigint;
    administrator?: GitHubAdministratorProfile;
    signal?: AbortSignal;
}>): Promise<VerifyHomeGitHubAppInstallationResult> {
    if (params.githubInstallationId <= 0n || params.githubOrganizationId <= 0n) {
        throw new RangeError("GitHub identifiers must be positive");
    }
    const prepared = await inTx(async (tx) => {
        const authority = await authorizeGitHubAppManagementInTx(tx, params);
        if (authority.status !== "authorized") {
            return { status: authority.status };
        }
        const registration = await tx.gitHubAppRegistration.findUnique({
            where: { id: params.registrationId },
            select: registrationSelect,
        });
        if (!registration || !rowHasOwner(registration, params.owner)) return { status: "not_found" as const };
        if (!isManagedGitHubHostApprovedByHome(await readHomeGovernancePolicyInTx(tx), registration.githubHost)) {
            return { status: "github_enterprise_origin_not_approved" as const };
        }
        if (registration.revision !== params.expectedRegistrationRevision) {
            return { status: "registration_revision_conflict" as const };
        }
        if (params.expectedRegistrationSecurityRevision !== undefined
            && registration.securityRevision !== params.expectedRegistrationSecurityRevision) {
            return { status: "registration_revision_conflict" as const };
        }
        const secrets = decryptRegistrationSecrets(registration);
        const access = readGitHubAppAccess(secrets);
        if (!access) return { status: "github_installation_evidence_invalid" as const };
        const network = await resolveManagedIdentityNetworkPolicyInTx(tx, {
            env: process.env,
            timeoutSeconds: 30,
        });
        if (params.expectedNetworkPolicyFingerprint !== undefined
            && network.fingerprint !== params.expectedNetworkPolicyFingerprint) {
            return { status: "github_network_policy_changed" as const };
        }
        if (params.administrator) {
            const githubUserLogin = params.administrator.githubUserLogin.trim();
            if (params.administrator.githubUserId <= 0n || !githubUserLogin) {
                return { status: "github_administrator_identity_required" as const };
            }
            return {
                status: "ready" as const,
                registration,
                secrets,
                access,
                githubIdentity: {
                    source: "oauth_profile" as const,
                    githubUserId: params.administrator.githubUserId,
                    githubUserLogin,
                },
                network,
            };
        }
        // The built-in `github` identity is minted only by github.com OAuth.
        // A GHES first installation instead supplies the ephemeral profile from
        // the registration-bound OAuth callback through the explicit entry point below.
        if (registration.githubHost !== "https://github.com") {
            return { status: "github_administrator_identity_required" as const };
        }
        const identity = await tx.accountIdentity.findFirst({
            where: { accountId: params.actorAccountId, provider: "github" },
            select: { id: true, providerUserId: true, providerLogin: true },
        });
        const githubUserId = identity ? parsePositiveDecimalBigInt(identity.providerUserId) : null;
        const githubUserLogin = identity?.providerLogin?.trim() ?? "";
        return identity && githubUserId && githubUserLogin
            ? {
                status: "ready" as const,
                registration,
                secrets,
                access,
                githubIdentity: { source: "account_identity" as const, ...identity, githubUserId, githubUserLogin },
                network,
            }
            : { status: "github_administrator_identity_required" as const };
    });
    if (prepared.status !== "ready") return prepared;

    const evidence = await proveGitHubInstallationAdministrator({
        githubHost: prepared.registration.githubHost,
        githubAppId: prepared.registration.githubAppId,
        ...prepared.access,
        githubInstallationId: params.githubInstallationId,
        githubOrganizationId: params.githubOrganizationId,
        administrator: prepared.githubIdentity,
        networkPolicy: prepared.network.policy,
        signal: params.signal,
    });
    if (!evidence.ok) return { status: evidence.code };

    return await inTx(async (tx): Promise<VerifyHomeGitHubAppInstallationResult> => {
        const recheckAdmission = await acquireGitHubAppMutationAdmissionInTx(tx, params);
        const authority = await authorizeGitHubAppManagementInTx(tx, params);
        if (authority.status !== "authorized") {
            return { status: authority.status };
        }
        const currentRegistration = await tx.gitHubAppRegistration.findUnique({
            where: { id: params.registrationId },
            select: registrationSelect,
        });
        if (!currentRegistration || !rowHasOwner(currentRegistration, params.owner)) return { status: "not_found" };
        if (!isManagedGitHubHostApprovedByHome(
            await readHomeGovernancePolicyInTx(tx),
            currentRegistration.githubHost,
        )) return { status: "github_enterprise_origin_not_approved" };
        if (currentRegistration.revision !== params.expectedRegistrationRevision
            || currentRegistration.securityRevision !== prepared.registration.securityRevision) {
            return { status: "registration_revision_conflict" };
        }
        const currentNetwork = await resolveManagedIdentityNetworkPolicyInTx(tx, {
            env: process.env,
            timeoutSeconds: 30,
        });
        if (currentNetwork.fingerprint !== prepared.network.fingerprint) {
            return { status: "github_network_policy_changed" };
        }
        if (prepared.githubIdentity.source === "account_identity") {
            const currentIdentity = await tx.accountIdentity.findFirst({
                where: { id: prepared.githubIdentity.id, accountId: params.actorAccountId, provider: "github" },
                select: { providerUserId: true, providerLogin: true },
            });
            if (!currentIdentity
                || currentIdentity.providerUserId !== prepared.githubIdentity.providerUserId
                || currentIdentity.providerLogin?.trim() !== prepared.githubIdentity.githubUserLogin) {
                return { status: "github_administrator_identity_required" };
            }
        }
        const currentInstallation = await tx.gitHubAppInstallation.findFirst({
            where: {
                registrationId: params.registrationId,
                OR: [
                    { githubInstallationId: params.githubInstallationId },
                    { githubOrganizationId: params.githubOrganizationId },
                ],
            },
            select: installationSelect,
        });
        if (currentInstallation && currentInstallation.githubInstallationId !== params.githubInstallationId) {
            return { status: "github_installation_mismatch" };
        }
        if (currentInstallation && currentInstallation.githubOrganizationId !== params.githubOrganizationId) {
            return { status: "github_organization_mismatch" };
        }
        if ((currentInstallation?.revision ?? 0) !== params.expectedInstallationRevision) {
            return { status: "installation_revision_conflict", currentRevision: currentInstallation?.revision ?? null };
        }
        const now = new Date();
        const data = {
            githubOrganizationLogin: evidence.value.githubOrganizationLogin,
            repositorySelection: evidence.value.repositorySelection,
            state: evidence.value.suspended ? "suspended" : "verified",
            verifiedPermissions: evidence.value.permissions,
            verifiedEvents: evidence.value.events,
            suspendedAt: evidence.value.suspended ? now : null,
            lastVerifiedAt: now,
        };
        const installation = currentInstallation
            ? await tx.gitHubAppInstallation.update({
                where: { id: currentInstallation.id },
                data: { ...data, revision: { increment: 1 } },
                select: installationSelect,
            })
            : await tx.gitHubAppInstallation.create({
                data: {
                    registrationId: params.registrationId,
                    githubInstallationId: params.githubInstallationId,
                    githubOrganizationId: params.githubOrganizationId,
                    ...data,
                },
                select: installationSelect,
            });
        await recheckAdmission();
        await ensureManagedGitHubIdentityProviderCandidateInTx(tx, {
            actorAccountId: params.actorAccountId,
            owner: params.owner,
            installationId: installation.id,
            organizationLogin: installation.githubOrganizationLogin,
        });
        const brokerEntryId = readVerificationBrokerEntryId(currentRegistration.verificationHealth);
        const registration = await tx.gitHubAppRegistration.update({
            where: { id: params.registrationId },
            data: {
                revision: { increment: 1 },
                state: "verified",
                verificationHealth: { v: 1, status: "verified", ...(brokerEntryId ? { brokerEntryId } : {}) },
                lastVerifiedAt: now,
            },
            select: registrationSelect,
        });
        await publishGitHubAppOwnerChangedInTx(tx, params.owner, params.registrationId, {
            actorAccountId: params.actorAccountId,
            detail: {
                action: "github_app.installation.verify",
                summary: { name: gitHubAppAuditName(registration), organization: installation.githubOrganizationLogin },
            },
        });
        return {
            status: "verified",
            registration: projectRegistration(registration, prepared.secrets),
            installation,
        };
    }, { isolationLevel: "Serializable" /* Installation verification checks identity and directory state before id-only binding writes. */ });
}

export async function verifyGitHubAppInstallation(params: GitHubAppManagementAuthorizationInput & Readonly<{
    registrationId: string;
    expectedRegistrationRevision: number;
    expectedInstallationRevision: number;
    githubInstallationId: bigint;
    githubOrganizationId: bigint;
    signal?: AbortSignal;
}>): Promise<VerifyHomeGitHubAppInstallationResult> {
    return await verifyGitHubAppInstallationWithAdministrator(params);
}

/**
 * Completes a registration-bound first-install OAuth proof without persisting
 * the ephemeral administrator credential or creating a second identity owner.
 */
export async function verifyGitHubAppInstallationWithAdministratorProfile(params: GitHubAppManagementAuthorizationInput & Readonly<{
    registrationId: string;
    expectedRegistrationRevision: number;
    expectedRegistrationSecurityRevision: number;
    expectedInstallationRevision: number;
    expectedNetworkPolicyFingerprint: string;
    githubInstallationId: bigint;
    githubOrganizationId: bigint;
    administrator: GitHubAdministratorProfile;
    signal?: AbortSignal;
}>): Promise<VerifyHomeGitHubAppInstallationResult> {
    return await verifyGitHubAppInstallationWithAdministrator(params);
}

export async function verifyHomeGitHubAppInstallation(params: Readonly<{
    actorAccountId: string;
    registrationId: string;
    expectedRegistrationRevision: number;
    expectedInstallationRevision: number;
    githubInstallationId: bigint;
    githubOrganizationId: bigint;
    signal?: AbortSignal;
}>): Promise<VerifyHomeGitHubAppInstallationResult> {
    return await verifyGitHubAppInstallation({ ...params, owner: { kind: "home" } });
}

export type RemoveHomeGitHubAppInstallationResult =
    | Readonly<{ status: "removed" }>
    | Readonly<{ status: GitHubAppManagementRefusal | "not_found" | "revision_conflict" }>
    | Readonly<{
        status: "blocked";
        blockers: Readonly<{ identityProviderInstances: number; directorySources: number }>;
    }>;

export async function removeGitHubAppInstallation(params: GitHubAppManagementAuthorizationInput & Readonly<{
    installationId: string;
    expectedRevision: number;
}>): Promise<RemoveHomeGitHubAppInstallationResult> {
    return await inTx(async (tx) => {
        const recheckAdmission = await acquireGitHubAppMutationAdmissionInTx(tx, params);
        const authority = await authorizeGitHubAppManagementInTx(tx, params);
        if (authority.status !== "authorized") {
            return { status: authority.status };
        }
        const installation = await tx.gitHubAppInstallation.findUnique({
            where: { id: params.installationId },
            include: {
                registration: { select: { ownerTeamId: true, githubAppSlug: true, githubAppId: true } },
                _count: { select: { identityProviderInstances: true, directorySources: true } },
            },
        });
        if (!installation || installation.registration.ownerTeamId !== ownerTeamId(params.owner)) {
            return { status: "not_found" };
        }
        if (installation.revision !== params.expectedRevision) return { status: "revision_conflict" };
        if (installation._count.identityProviderInstances > 0 || installation._count.directorySources > 0) {
            return {
                status: "blocked",
                blockers: {
                    identityProviderInstances: installation._count.identityProviderInstances,
                    directorySources: installation._count.directorySources,
                },
            };
        }
        const removed = await tx.gitHubAppInstallation.deleteMany({
            where: { id: params.installationId, revision: params.expectedRevision },
        });
        if (removed.count === 1) {
            await recheckAdmission();
            await publishGitHubAppOwnerChangedInTx(tx, params.owner, installation.registrationId, {
                actorAccountId: params.actorAccountId,
                detail: {
                    action: "github_app.installation.remove",
                    summary: {
                        name: gitHubAppAuditName(installation.registration),
                        organization: installation.githubOrganizationLogin,
                    },
                },
            });
        }
        return { status: removed.count === 1 ? "removed" : "revision_conflict" };
    }, { isolationLevel: "Serializable" /* Installation removal participates in provider/directory source and binding admission. */ });
}

export async function removeHomeGitHubAppInstallation(params: Readonly<{
    actorAccountId: string;
    installationId: string;
    expectedRevision: number;
}>): Promise<RemoveHomeGitHubAppInstallationResult> {
    return await removeGitHubAppInstallation({ ...params, owner: { kind: "home" } });
}
