import { randomBytes } from "node:crypto";
import * as privacyKit from "privacy-kit";
import {
    TeamCredentialExternalApiKeyCreateInputV1Schema,
    TeamCredentialExternalApiKeyAuthorizeInputV1Schema,
    TeamCredentialExternalApiKeySummaryV1Schema,
    createTeamCredentialExternalApiKeyDisplayPrefixV1,
    formatTeamCredentialExternalApiKeyV1,
    parseTeamCredentialExternalApiKeyV1,
    type TeamCredentialExternalApiKeyCreateInputV1,
    type TeamCredentialExternalApiKeyCreateOutputV1,
    type TeamCredentialExternalApiKeyListOutputV1,
    type TeamCredentialExternalApiKeySummaryV1,
} from "@happier-dev/protocol/teams";
import { AuthTokenAuthenticationEvidenceSnapshotV1Schema } from '@happier-dev/protocol/auth/authToken';
import { parseAuthenticationEvidenceSnapshot, resolveCurrentAuthenticationEvidenceInTx } from "@/app/auth/authenticationEvidence";
import { qualifyTeamAuthenticationInTx, qualifyTeamAuthenticationsInTx } from "@/app/auth/entry/qualifyTeamAuthentication";
import type { TeamAuthenticationReadCapture } from "@/app/auth/entry/teamAuthenticationReadCapture";
import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { readHomeGovernancePolicyInTx } from "@/app/home/governance/governancePolicy";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { acquireTeamMembershipAccountAdmissionInTx } from "../memberships/membershipService";
import { acquireTeamMutationAccountAdmissionInTx } from "../memberships/sessionAccessEffects";
import { AccountStatus } from "@/storage/enums.generated";
import { resolveTeamActorContextInTx, type TeamOperationAuthenticationContext } from "../actorContext";
import { resolveTeamCredentialCapabilities } from "../capabilities";
import { publishTeamChangedInTx } from "../teamChanges";
import { admitAccountCredentialResourceCustodianInTx, isTeamCredentialResourceOutsider, mayUseTeamCredentialExternalApiKey, resolveTeamCredentialEntitlementInTx, type TeamCredentialEntitlementDecision } from "./resourceAccess";
import {
    recordTeamCredentialExternalApiKeyActivitiesInTx,
    recordTeamCredentialExternalApiKeyActivityInTx,
    type TeamCredentialActivityActor,
} from "./resourceActivity";
import { createSha256SecretDigest, sha256SecretDigestMatches } from "../../auth/secretDigest";
import { qualifyTeamCredentialOperationInTx } from "./resourceRead";
import { admitTeamCredentialWithdrawalInTx } from "./resourceWithdrawalAdmission";
import { readTeamCredentialSourceBinding } from "./sourceBindingRead";
import {
    prepareTeamCredentialExternalApiKeyLabelForWriteInTx,
    projectTeamCredentialExternalApiKeyLabelForRecipient,
    readTeamCredentialExternalApiKeyLabelStored,
} from './privateLabels';

const EXTERNAL_API_KEY_SECRET_BYTES = 32;

type ExternalApiKeyRow = Readonly<{
    id: string;
    resourceId: string;
    teamMembershipId: string;
    label: string;
    displayPrefix: string;
    createdAt: Date;
    lastUsedAt: Date | null;
    expiresAt: Date | null;
    authenticationEvidence: unknown;
    membership: Readonly<{ accountId: string }>;
    resource: Readonly<{ team: Readonly<{ id: string; authenticationPolicy: unknown }> | null }>;
}>;

const SUMMARY_SELECT = {
    id: true, resourceId: true, teamMembershipId: true, label: true, displayPrefix: true,
    createdAt: true, lastUsedAt: true, expiresAt: true, authenticationEvidence: true,
    membership: { select: { accountId: true } },
    resource: { select: { custodianAccountId: true, team: { select: { id: true, authenticationPolicy: true } } } },
} as const;

export type CreateTeamCredentialExternalApiKeyResult =
    | Readonly<{ ok: true; token: string; key: TeamCredentialExternalApiKeyCreateOutputV1["key"] }>
    | Readonly<{ ok: false; error: "invalid_resource_input" | "resource_not_found" | "resource_forbidden" | "member_not_eligible" | "session_policy_incompatible" | "resource_changed" | "resource_corrupt" | "team_authentication_required" | "team_authentication_policy_unavailable" | "team_seat_required" }>;

export type ListTeamCredentialExternalApiKeysResult =
    | Readonly<{ ok: true; keys: TeamCredentialExternalApiKeyListOutputV1["keys"] }>
    | Readonly<{ ok: false; error: "invalid_resource_input" | "resource_not_found" | "resource_forbidden" | "resource_corrupt" | "team_authentication_required" | "team_authentication_policy_unavailable" | "team_seat_required" }>;

export type RevokeTeamCredentialExternalApiKeyResult =
    | Readonly<{ ok: true; keyId: string; revoked: boolean }>
    | Readonly<{ ok: false; error: "invalid_resource_input" | "resource_not_found" | "resource_forbidden" | "team_authentication_required" | "team_authentication_policy_unavailable" | "team_seat_required" }>;

export type RevokeAllTeamCredentialExternalApiKeysResult =
    | Readonly<{ ok: true; resourceId: string; revokedCount: number }>
    | Readonly<{ ok: false; error: "invalid_resource_input" | "resource_not_found" | "resource_forbidden" | "team_authentication_required" | "team_authentication_policy_unavailable" }>;

export type VerifyTeamCredentialExternalApiKeyResult =
    | Extract<CurrentTeamCredentialExternalApiKeyAuthorityResult, { ok: true }>
    | Readonly<{ ok: false; reason: "invalid_token" }>;

export type CurrentTeamCredentialExternalApiKeyAuthorityResult =
    | Readonly<{
        ok: true;
        keyId: string;
        resourceId: string;
        teamId: string;
        assignedAccountId: string;
        assignedTeamMembershipId: string;
        custodianAccountId: string;
        brokerMachineId: string | null;
        brokerPoolId: string | null;
        resourceRevision: number;
        quotaVisible: boolean;
        sourceBindingJson: string;
        currentBrokerOperationJson: string | null;
        expiresAt: Date | null;
    }>
    | Readonly<{ ok: false; reason: "operation_not_current" | "resource_forbidden" | "team_seat_required" }>;

function digestSecret(secret: string): string {
    return privacyKit.encodeBase64(new Uint8Array(createSha256SecretDigest(secret)), "base64url").replace(/=+$/u, "");
}

function digestMatches(storedDigest: string, suppliedSecret: string): boolean {
    return sha256SecretDigestMatches(storedDigest, suppliedSecret);
}

async function captureExternalApiKeyListAuthReadsInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; accountIds: readonly string[] }>,
): Promise<ReadonlyMap<string, TeamAuthenticationReadCapture>> {
    const accountIds = [...new Set(input.accountIds)];
    if (accountIds.length === 0) return new Map();
    const home = await readHomeGovernancePolicyInTx(tx);
    const providers = await tx.identityProviderInstance.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const connections = await tx.teamIdentityConnection.findMany({
        where: {
            OR: [
                { teamId: null },
                { teamId: input.teamId },
                { providerInstance: { kind: "workos_sso" } },
            ],
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const installationIds = [...new Set(providers.flatMap(provider =>
        provider.githubAppInstallationId ? [provider.githubAppInstallationId] : [],
    ))];
    const readInstallations = (ids: readonly string[]) => tx.gitHubAppInstallation.findMany({
        where: { id: { in: [...ids] } },
        include: { registration: true },
    });
    const installations: Awaited<ReturnType<typeof readInstallations>> = [];
    for (const chunk of portableQueryChunks({ values: installationIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        installations.push(...await readInstallations(chunk));
    }
    const accountsById = new Map<string, NonNullable<TeamAuthenticationReadCapture["account"]>>();
    const passwordAccountIds = new Set<string>();
    const identitiesByAccountId = new Map<string, TeamAuthenticationReadCapture["identities"][number][]>();
    for (const chunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const accounts = await tx.account.findMany({
            where: { id: { in: [...chunk] } },
            select: { id: true, status: true, publicKey: true, encryptionMode: true },
        });
        const passwords = await tx.accountPasswordCredential.findMany({
            where: { accountId: { in: [...chunk] } },
            select: { accountId: true },
        });
        const identities = await tx.accountIdentity.findMany({
            where: { accountId: { in: [...chunk] } },
            select: { id: true, accountId: true, provider: true, eligibilityStatus: true },
        });
        for (const account of accounts) accountsById.set(account.id, account);
        for (const password of passwords) passwordAccountIds.add(password.accountId);
        for (const identity of identities) {
            const list = identitiesByAccountId.get(identity.accountId);
            if (list) list.push(identity);
            else identitiesByAccountId.set(identity.accountId, [identity]);
        }
    }
    return new Map(accountIds.map(accountId => [accountId, {
        home,
        providers,
        connections,
        installations,
        account: accountsById.get(accountId) ?? null,
        hasPasswordCredential: passwordAccountIds.has(accountId),
        identities: identitiesByAccountId.get(accountId) ?? [],
    } satisfies TeamAuthenticationReadCapture]));
}

async function project(
    tx: Tx,
    row: ExternalApiKeyRow,
    actorAccountId: string,
    ownEntitlement: TeamCredentialEntitlementDecision | null,
    env = process.env,
    readCapture?: TeamAuthenticationReadCapture,
): Promise<TeamCredentialExternalApiKeySummaryV1 | null> {
    const { team } = row.resource;
    if (!team) return null;
    const qualification = readCapture
        ? (await qualifyTeamAuthenticationsInTx(tx, {
            env,
            teams: [team],
            accountId: row.membership.accountId,
            verifiedCredentialEvidence: parseAuthenticationEvidenceSnapshot(row.authenticationEvidence)?.evidence,
            operationContext: { kind: "account_automation" },
        }, readCapture)).get(team.id) ?? { status: "unavailable" as const }
        : await qualifyTeamAuthenticationInTx(tx, {
            env, team, accountId: row.membership.accountId,
            verifiedCredentialEvidence: parseAuthenticationEvidenceSnapshot(row.authenticationEvidence)?.evidence,
            operationContext: { kind: "account_automation" },
        });
    const label = projectTeamCredentialExternalApiKeyLabelForRecipient({
        serialized: row.label,
        recipientAccountId: actorAccountId,
    });
    if (label === null) return null;
    return TeamCredentialExternalApiKeySummaryV1Schema.parse({
        keyId: row.id,
        resourceId: row.resourceId,
        teamMembershipId: row.teamMembershipId,
        label,
        displayPrefix: row.displayPrefix,
        createdAt: row.createdAt.toISOString(),
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        authenticationStatus: qualification.status,
        canAuthorize: row.membership.accountId === actorAccountId && ownEntitlement !== null && mayUseTeamCredentialExternalApiKey(ownEntitlement)
            && (row.expiresAt === null || row.expiresAt > new Date()),
    });
}

const MANAGED_TEAM_CREDENTIAL_RESOURCE_SELECT = {
    id: true,
    teamId: true,
    custodianAccountId: true,
    sessionUsePolicy: true,
    sourceBindingJson: true,
} as const;

type ManagedTeamCredentialResource = Readonly<{
    id: string;
    teamId: string;
    custodianAccountId: string;
    sessionUsePolicy: string;
    sourceBindingJson: string;
}>;

/** Qualified Provider purposes are available to admitted Team Sessions and Runs. */
function isConnectedAccountProviderPurposeSource(sourceBindingJson: string): boolean {
    const source = readTeamCredentialSourceBinding(sourceBindingJson);
    return source.success && source.data.kind === "connected_account" && source.data.providerPurpose !== undefined;
}

/**
 * Outcome of the shared manager-authority preflight. Tagged so callers narrow a
 * real discriminated union instead of probing an optional qualification.
 */
type ManagedExternalApiKeyResource =
    | Readonly<{ status: "missing" }>
    | Readonly<{ status: "forbidden" }>
    | Readonly<{
        status: "unqualified";
        error: "team_authentication_required" | "team_authentication_policy_unavailable";
    }>
    | Readonly<{ status: "authorized"; resource: ManagedTeamCredentialResource }>;

/** Manager authority and the manager's own authentication are independent of assigned-key proof. */
async function resolveManagedResourceInTx(tx: Tx, input: Readonly<{
    resourceId: string;
    actorAccountId: string;
    authentication: TeamOperationAuthenticationContext;
    preloadedResource?: (Omit<ManagedTeamCredentialResource, 'teamId'> & Readonly<{ teamId: string | null }>) | null;
}>): Promise<ManagedExternalApiKeyResource> {
    const resource = input.preloadedResource !== undefined
        ? input.preloadedResource
        : await tx.teamCredentialResource.findUnique({
            where: { id: input.resourceId },
            select: MANAGED_TEAM_CREDENTIAL_RESOURCE_SELECT,
        });
    if (!resource) return { status: "missing" };
    const { teamId } = resource;
    if (teamId === null) return { status: resource.custodianAccountId === input.actorAccountId ? "forbidden" : "missing" };
    const actor = await resolveTeamActorContextInTx(tx, { teamId, actorAccountId: input.actorAccountId });
    if (!actor || !resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt }).manageCredentials) {
        return { status: isTeamCredentialResourceOutsider({
            actor, custodianAccountId: resource.custodianAccountId, actorAccountId: input.actorAccountId,
        }) ? "missing" : "forbidden" };
    }
    const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
    if (!qualification.ok) return { status: "unqualified", error: qualification.error };
    return { status: "authorized", resource: { ...resource, teamId } };
}

function validExpiry(expiresAt: string | null, now: Date): Date | null | undefined {
    if (expiresAt === null) return null;
    const parsed = new Date(expiresAt);
    return Number.isFinite(parsed.getTime()) && parsed > now ? parsed : undefined;
}

/** Creates a resource-scoped bearer after re-reading both manager authority and assigned membership access. */
export async function createTeamCredentialExternalApiKeyInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; authentication: TeamOperationAuthenticationContext } & TeamCredentialExternalApiKeyCreateInputV1>,
    nowInput: Date = new Date(),
): Promise<CreateTeamCredentialExternalApiKeyResult> {
    const { actorAccountId, authentication, ...credentialInput } = input;
    const parsed = TeamCredentialExternalApiKeyCreateInputV1Schema.safeParse(credentialInput);
    if (!parsed.success) return { ok: false, error: "invalid_resource_input" };
    const resourceIdentity = await tx.teamCredentialResource.findUnique({
        where: { id: parsed.data.resourceId }, select: { custodianAccountId: true, teamId: true },
    });
    if (resourceIdentity?.teamId != null) {
        await acquireTeamMembershipAccountAdmissionInTx(tx, {
            teamId: resourceIdentity.teamId, accountIds: [actorAccountId, resourceIdentity.custodianAccountId],
            membershipIds: [parsed.data.teamMembershipId],
            discussions: 'unchanged',
        });
    }
    const now = new Date(nowInput.getTime());
    const expiresAt = validExpiry(parsed.data.expiresAt, now);
    if (expiresAt === undefined) return { ok: false, error: "invalid_resource_input" };
    const managed = await resolveManagedResourceInTx(tx, {
        resourceId: parsed.data.resourceId,
        actorAccountId,
        authentication,
    });
    if (managed.status === "missing") return { ok: false, error: "resource_not_found" };
    if (managed.status === "forbidden") return { ok: false, error: "resource_forbidden" };
    if (managed.status === "unqualified") return { ok: false, error: managed.error };
    const resource = managed.resource;
    if (resource.custodianAccountId !== resourceIdentity?.custodianAccountId) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    if (resource.sessionUsePolicy !== "personal_allowed") return { ok: false, error: "session_policy_incompatible" };
    if (isConnectedAccountProviderPurposeSource(resource.sourceBindingJson)) return { ok: false, error: "resource_forbidden" };

    const membership = await tx.teamMembership.findFirst({
        where: { id: parsed.data.teamMembershipId, teamId: resource.teamId },
        select: { id: true, accountId: true, status: true, account: { select: { status: true } } },
    });
    if (!membership || membership.status !== "active" || membership.account.status !== AccountStatus.active) {
        return { ok: false, error: "member_not_eligible" };
    }
    const entitlement = await resolveTeamCredentialEntitlementInTx(tx, { resourceId: resource.id, accountId: membership.accountId });
    if (!mayUseTeamCredentialExternalApiKey(entitlement)) return { ok: false, error: !entitlement.ok && entitlement.reason === 'team_seat_required'
        ? entitlement.reason : "member_not_eligible" };
    const label = await prepareTeamCredentialExternalApiKeyLabelForWriteInTx({
        tx,
        ownerAccountId: actorAccountId,
        teamId: resource.teamId,
        label: parsed.data.label,
    });
    if (label.kind !== 'ready') return { ok: false, error: 'invalid_resource_input' };

    const evidence = membership.accountId === actorAccountId
        ? await resolveCurrentAuthenticationEvidenceInTx(tx, {
            env: authentication.env ?? process.env, accountId: actorAccountId, evidence: authentication.authenticationEvidence,
        }) : [];

    const keyId = parsed.data.keyId;
    if (await tx.teamCredentialExternalApiKey.findUnique({ where: { id: keyId }, select: { id: true } })) {
        return { ok: false, error: 'resource_changed' };
    }
    const secret = privacyKit.encodeBase64(new Uint8Array(randomBytes(EXTERNAL_API_KEY_SECRET_BYTES)), "base64url").replace(/=+$/u, "");
    const displayPrefix = createTeamCredentialExternalApiKeyDisplayPrefixV1(keyId);
    const row = await tx.teamCredentialExternalApiKey.create({
        data: {
            id: keyId,
            resourceId: resource.id,
            teamMembershipId: membership.id,
            label: label.serialized,
            displayPrefix,
            secretDigest: digestSecret(secret),
            createdAt: now,
            expiresAt,
            ...(evidence.length > 0 ? { authenticationEvidence: AuthTokenAuthenticationEvidenceSnapshotV1Schema.parse({ v: 1, evidence }) } : {}),
        },
        select: SUMMARY_SELECT,
    });
    await recordTeamCredentialExternalApiKeyActivityInTx(tx, {
        teamId: resource.teamId,
        resourceId: resource.id,
        externalApiKeyId: keyId,
        kind: "external_key_created",
        actor: { kind: "account", accountId: actorAccountId },
        label: label.label,
    });
    await publishTeamChangedInTx(tx, { teamId: resource.teamId, additionalAccountIds: [resource.custodianAccountId, actorAccountId, membership.accountId], discussions: 'unchanged' });
    const key = await project(tx, row, actorAccountId, entitlement, authentication.env);
    if (key === null) throw new Error('Validated external API-key label failed recipient projection');
    return { ok: true, token: formatTeamCredentialExternalApiKeyV1({ keyId, secret }), key };
}

/** Lists safe key metadata only; plaintext and digest never cross this boundary. */
export async function listTeamCredentialExternalApiKeysInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; resourceId: string; authentication: TeamOperationAuthenticationContext }>,
): Promise<ListTeamCredentialExternalApiKeysResult> {
    if (!input.resourceId.trim()) return { ok: false, error: "invalid_resource_input" };
    const resource = await tx.teamCredentialResource.findUnique({ where: { id: input.resourceId }, select: { id: true, teamId: true, custodianAccountId: true } });
    if (!resource) return { ok: false, error: "resource_not_found" };
    if (resource.teamId === null) {
        return await admitAccountCredentialResourceCustodianInTx(tx, {
            custodianAccountId: resource.custodianAccountId,
            actorAccountId: input.actorAccountId,
        }) ? { ok: true, keys: [] } : { ok: false, error: "resource_not_found" };
    }
    const actor = await resolveTeamActorContextInTx(tx, { teamId: resource.teamId, actorAccountId: input.actorAccountId });
    const managerQualification = actor !== null && resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt }).manageCredentials
        ? await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication) : null;
    const manager = managerQualification?.ok === true;
    let entitlement: TeamCredentialEntitlementDecision | null = null;
    if (!manager) {
        entitlement = await resolveTeamCredentialEntitlementInTx(tx, { resourceId: resource.id, accountId: input.actorAccountId });
        if (!mayUseTeamCredentialExternalApiKey(entitlement)) return { ok: false, error: !entitlement.ok && entitlement.reason === 'team_seat_required'
            ? entitlement.reason : managerQualification?.ok === false
            ? managerQualification.error
            : isTeamCredentialResourceOutsider({
                actor, custodianAccountId: resource.custodianAccountId, actorAccountId: input.actorAccountId,
            }) ? "resource_not_found" : "resource_forbidden" };
    }
    const rows = await tx.teamCredentialExternalApiKey.findMany({
        where: { resourceId: input.resourceId, ...(manager ? {} : { membership: { accountId: input.actorAccountId } }) },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: SUMMARY_SELECT,
    });
    if (manager && rows.some(row => row.membership.accountId === input.actorAccountId)) {
        entitlement = await resolveTeamCredentialEntitlementInTx(tx, { resourceId: resource.id, accountId: input.actorAccountId });
    }
    const readCaptureByAccountId = rows.length > 1 && rows[0]!.resource.team?.authenticationPolicy != null
        ? await captureExternalApiKeyListAuthReadsInTx(tx, {
            teamId: resource.teamId,
            accountIds: rows.map(row => row.membership.accountId),
        })
        : null;
    // One read of the Home's settings serves every key of the list.
    const env = readCaptureByAccountId
        ? await readHomeEffectiveEnv({ env: input.authentication.env, tx })
        : input.authentication.env;
    const keys: Array<TeamCredentialExternalApiKeySummaryV1 | null> = [];
    for (const row of rows) {
        keys.push(await project(
            tx,
            row,
            input.actorAccountId,
            entitlement,
            env,
            readCaptureByAccountId?.get(row.membership.accountId),
        ));
    }
    return keys.some((key) => key === null)
        ? { ok: false, error: 'resource_corrupt' }
        : { ok: true, keys: keys.filter((key): key is TeamCredentialExternalApiKeySummaryV1 => key !== null) };
}

/** The exact assignee replaces only the key's qualification snapshot, never its bearer. */
export async function authorizeTeamCredentialExternalApiKeyInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; resourceId: string; keyId: string; authentication: TeamOperationAuthenticationContext }>,
): Promise<Readonly<{ ok: true; key: TeamCredentialExternalApiKeySummaryV1 }> | Extract<ListTeamCredentialExternalApiKeysResult, { ok: false }>> {
    const { actorAccountId, authentication, ...keyInput } = input;
    const parsed = TeamCredentialExternalApiKeyAuthorizeInputV1Schema.safeParse(keyInput);
    if (!parsed.success) return { ok: false, error: "invalid_resource_input" };
    const resourceIdentity = await tx.teamCredentialResource.findUnique({
        where: { id: parsed.data.resourceId }, select: { custodianAccountId: true, teamId: true },
    });
    if (resourceIdentity?.teamId != null) {
        await acquireTeamMutationAccountAdmissionInTx(tx, { teamId: resourceIdentity.teamId, accountIds: [actorAccountId, resourceIdentity.custodianAccountId], discussions: 'unchanged' });
    }
    const row = await tx.teamCredentialExternalApiKey.findFirst({
        where: { id: parsed.data.keyId, resourceId: parsed.data.resourceId }, select: SUMMARY_SELECT,
    });
    const team = row?.resource.team;
    if (!row || !team || row.membership.accountId !== actorAccountId || (row.expiresAt !== null && row.expiresAt <= new Date())) {
        return { ok: false, error: "resource_forbidden" };
    }
    if (row.resource.custodianAccountId !== resourceIdentity?.custodianAccountId) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    const entitlement = await resolveTeamCredentialEntitlementInTx(tx, { resourceId: row.resourceId, accountId: actorAccountId });
    if (!mayUseTeamCredentialExternalApiKey(entitlement)) return { ok: false, error: !entitlement.ok && entitlement.reason === 'team_seat_required'
        ? entitlement.reason : "resource_forbidden" };
    const actor = await resolveTeamActorContextInTx(tx, { teamId: team.id, actorAccountId });
    if (!actor) return { ok: false, error: "resource_forbidden" };
    const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, authentication);
    if (!qualification.ok) return { ok: false, error: qualification.error };
    const evidence = await resolveCurrentAuthenticationEvidenceInTx(tx, {
        env: authentication.env ?? process.env, accountId: actorAccountId, evidence: authentication.authenticationEvidence,
    });
    const authenticationEvidence = evidence.length > 0
        ? AuthTokenAuthenticationEvidenceSnapshotV1Schema.parse({ v: 1, evidence })
        : null;
    const key = await project(tx, { ...row, authenticationEvidence }, actorAccountId, entitlement, authentication.env);
    if (key === null) return { ok: false, error: 'resource_corrupt' };

    await tx.teamCredentialExternalApiKey.update({
        where: { id: row.id },
        data: { authenticationEvidence: authenticationEvidence ?? getActivePrismaRuntime().DbNull },
        select: { id: true },
    });
    await publishTeamChangedInTx(tx, { teamId: team.id, additionalAccountIds: [actorAccountId], discussions: 'unchanged' });
    return { ok: true, key };
}

export async function revokeTeamCredentialExternalApiKeyInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; resourceId: string; keyId: string; authentication: TeamOperationAuthenticationContext }>,
): Promise<RevokeTeamCredentialExternalApiKeyResult> {
    if (!input.resourceId.trim() || !input.keyId.trim()) return { ok: false, error: "invalid_resource_input" };
    const admittedResource = await admitTeamCredentialWithdrawalInTx(tx, input);
    if (!admittedResource) return { ok: false, error: "resource_not_found" };
    const managed = await resolveManagedResourceInTx(tx, { ...input, preloadedResource: admittedResource });
    if (managed.status === "missing") return { ok: false, error: "resource_not_found" };
    if (managed.status === "forbidden") return { ok: false, error: "resource_forbidden" };
    if (managed.status === "unqualified") return { ok: false, error: managed.error };
    const key = await tx.teamCredentialExternalApiKey.findFirst({
        where: { id: input.keyId, resourceId: input.resourceId },
        select: { id: true, label: true },
    });
    if (!key) return { ok: true, keyId: input.keyId, revoked: false };
    const deleted = await tx.teamCredentialExternalApiKey.deleteMany({ where: { id: input.keyId, resourceId: input.resourceId } });
    if (deleted.count !== 1) return { ok: true, keyId: input.keyId, revoked: false };
    const label = readTeamCredentialExternalApiKeyLabelStored(key.label);
    if (label !== null) {
        await recordTeamCredentialExternalApiKeyActivityInTx(tx, {
            teamId: managed.resource.teamId,
            resourceId: managed.resource.id,
            externalApiKeyId: key.id,
            kind: "external_key_revoked",
            actor: { kind: "account", accountId: input.actorAccountId },
            label,
        });
    }
    await publishTeamChangedInTx(tx, { teamId: managed.resource.teamId, additionalAccountIds: [managed.resource.custodianAccountId, input.actorAccountId], discussions: 'unchanged' });
    return { ok: true, keyId: input.keyId, revoked: true };
}

export async function revokeAllTeamCredentialExternalApiKeysInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; resourceId: string; authentication: TeamOperationAuthenticationContext }>,
): Promise<RevokeAllTeamCredentialExternalApiKeysResult> {
    if (!input.resourceId.trim()) return { ok: false, error: "invalid_resource_input" };
    const admittedResource = await admitTeamCredentialWithdrawalInTx(tx, input);
    if (!admittedResource) return { ok: false, error: "resource_not_found" };
    const managed = await resolveManagedResourceInTx(tx, { ...input, preloadedResource: admittedResource });
    if (managed.status === "missing") return { ok: false, error: "resource_not_found" };
    if (managed.status === "forbidden") return { ok: false, error: "resource_forbidden" };
    if (managed.status === "unqualified") return { ok: false, error: managed.error };
    const keys = await tx.teamCredentialExternalApiKey.findMany({ where: { resourceId: input.resourceId }, select: { id: true, label: true } });
    if (keys.length === 0) return { ok: true, resourceId: input.resourceId, revokedCount: 0 };
    const deleted = await tx.teamCredentialExternalApiKey.deleteMany({ where: { resourceId: input.resourceId } });
    const activities = keys.flatMap((key) => {
        const label = readTeamCredentialExternalApiKeyLabelStored(key.label);
        return label === null ? [] : [{
            teamId: managed.resource.teamId,
            resourceId: managed.resource.id,
            externalApiKeyId: key.id,
            kind: "external_key_revoked" as const,
            actor: { kind: "account" as const, accountId: input.actorAccountId },
            label,
        }];
    });
    await recordTeamCredentialExternalApiKeyActivitiesInTx(tx, activities);
    await publishTeamChangedInTx(tx, { teamId: managed.resource.teamId, additionalAccountIds: [managed.resource.custodianAccountId, input.actorAccountId], discussions: 'unchanged' });
    return { ok: true, resourceId: input.resourceId, revokedCount: deleted.count };
}

/** Batched revocation of all external API keys across one or more ended membership lifetimes. */
export async function revokeTeamCredentialExternalApiKeysForMembershipsInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; membershipIds: readonly string[]; actor: TeamCredentialActivityActor }>,
): Promise<number> {
    const uniqueMembershipIds = [...new Set(input.membershipIds)];
    if (uniqueMembershipIds.length === 0) return 0;
    const keys: Array<{ id: string; label: string; resourceId: string }> = [];
    for (const ids of portableQueryChunks({ values: uniqueMembershipIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        keys.push(...await tx.teamCredentialExternalApiKey.findMany({
            where: { teamMembershipId: { in: [...ids] }, resource: { teamId: input.teamId } },
            select: { id: true, label: true, resourceId: true },
        }));
    }
    if (keys.length === 0) return 0;
    const activities = keys.flatMap((key) => {
        const label = readTeamCredentialExternalApiKeyLabelStored(key.label);
        return label === null ? [] : [{
            teamId: input.teamId,
            resourceId: key.resourceId,
            externalApiKeyId: key.id,
            kind: "external_key_revoked" as const,
            actor: input.actor,
            label,
        }];
    });
    await recordTeamCredentialExternalApiKeyActivitiesInTx(tx, activities);
    let revokedCount = 0;
    for (const ids of portableQueryChunks({ values: keys.map((key) => key.id), bindingsPerValue: 1, fixedBindings: 1 })) {
        const deleted = await tx.teamCredentialExternalApiKey.deleteMany({
            where: { id: { in: [...ids] } },
        });
        revokedCount += deleted.count;
    }
    return revokedCount;
}

/** Revokes all keys for an ended membership lifetime before its FK row disappears. */
export async function revokeTeamCredentialExternalApiKeysForMembershipInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; membershipId: string; actor: TeamCredentialActivityActor }>,
): Promise<number> {
    return await revokeTeamCredentialExternalApiKeysForMembershipsInTx(tx, {
        teamId: input.teamId,
        membershipIds: [input.membershipId],
        actor: input.actor,
    });
}

/**
 * Admits a public bearer or a catalog read with no retained operation. The
 * public bearer is stripped at the Home edge and never sent to the broker.
 */
export async function resolveCurrentTeamCredentialExternalApiKeyAuthorityInTx(
    tx: Tx,
    input:
        | Readonly<{ kind: "bearer"; token: string }>
        | Readonly<{ kind: "admitted_key"; keyId: string }>,
    nowInput: Date = new Date(),
): Promise<CurrentTeamCredentialExternalApiKeyAuthorityResult> {
    let keyId: string;
    let suppliedSecret: string | null = null;
    if (input.kind === "bearer") {
        try {
            const parsed = parseTeamCredentialExternalApiKeyV1(input.token);
            keyId = parsed.keyId;
            suppliedSecret = parsed.secret;
        } catch {
            return { ok: false, reason: "operation_not_current" };
        }
    } else {
        keyId = input.keyId;
    }
    const identity = await tx.teamCredentialExternalApiKey.findUnique({
        where: { id: keyId },
        select: { teamMembershipId: true, resource: { select: { custodianAccountId: true, teamId: true } } },
    });
    if (identity?.resource.teamId == null) return { ok: false, reason: "operation_not_current" };
    await acquireTeamMembershipAccountAdmissionInTx(tx, {
        teamId: identity.resource.teamId,
        accountIds: [identity.resource.custodianAccountId], membershipIds: [identity.teamMembershipId],
        discussions: 'unchanged',
    });
    const row = await tx.teamCredentialExternalApiKey.findUnique({
        where: { id: keyId },
        select: {
            id: true, resourceId: true, teamMembershipId: true, secretDigest: true,
            expiresAt: true, authenticationEvidence: true, currentBrokerOperationJson: true,
            resource: {
                select: {
                    teamId: true,
                    custodianAccountId: true,
                    brokerMachineId: true,
                    brokerPoolId: true,
                    revision: true,
                    quotaVisible: true,
                    sourceBindingJson: true,
                    enabled: true,
                    sessionUsePolicy: true,
                },
            },
            membership: { select: { accountId: true, status: true, account: { select: { status: true } } } },
        },
    });
    if (row && row.resource.custodianAccountId !== identity.resource.custodianAccountId) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    const now = new Date(nowInput.getTime());
    const teamId = row?.resource.teamId;
    if (!row || teamId == null || (suppliedSecret !== null && !digestMatches(row.secretDigest, suppliedSecret))
        || (row.expiresAt !== null && row.expiresAt <= now)
        || row.membership.status !== "active"
        || row.membership.account.status !== AccountStatus.active) {
        return { ok: false, reason: "operation_not_current" };
    }
    if (!row.resource.enabled || row.resource.sessionUsePolicy !== "personal_allowed"
        || isConnectedAccountProviderPurposeSource(row.resource.sourceBindingJson)) {
        return { ok: false, reason: "resource_forbidden" };
    }
    const entitlement = await resolveTeamCredentialEntitlementInTx(tx, { resourceId: row.resourceId, accountId: row.membership.accountId });
    if (!mayUseTeamCredentialExternalApiKey(entitlement)) return { ok: false, reason: !entitlement.ok && entitlement.reason === 'team_seat_required'
        ? entitlement.reason : "resource_forbidden" };
    const actor = await resolveTeamActorContextInTx(tx, { teamId, actorAccountId: row.membership.accountId });
    if (!actor) return { ok: false, reason: "resource_forbidden" };
    const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, {
        authenticationAuthority: "account_automation",
        authenticationEvidence: parseAuthenticationEvidenceSnapshot(row.authenticationEvidence)?.evidence,
    });
    if (!qualification.ok) return { ok: false, reason: "resource_forbidden" };
    return {
        ok: true,
        keyId: row.id,
        resourceId: row.resourceId,
        teamId,
        assignedAccountId: row.membership.accountId,
        assignedTeamMembershipId: row.teamMembershipId,
        custodianAccountId: row.resource.custodianAccountId,
        brokerMachineId: row.resource.brokerMachineId,
        brokerPoolId: row.resource.brokerPoolId,
        resourceRevision: row.resource.revision,
        quotaVisible: row.resource.quotaVisible,
        sourceBindingJson: row.resource.sourceBindingJson,
        currentBrokerOperationJson: row.currentBrokerOperationJson,
        expiresAt: row.expiresAt,
    };
}

/** Verifies and rechecks current resource/member entitlement before any broker dispatch. */
export async function verifyTeamCredentialExternalApiKeyInTx(
    tx: Tx,
    input: Readonly<{ token: string }>,
    nowInput: Date = new Date(),
): Promise<VerifyTeamCredentialExternalApiKeyResult> {
    const result = await resolveCurrentTeamCredentialExternalApiKeyAuthorityInTx(
        tx,
        { kind: "bearer", token: input.token },
        nowInput,
    );
    if (!result.ok) return { ok: false, reason: "invalid_token" };
    return result;
}
