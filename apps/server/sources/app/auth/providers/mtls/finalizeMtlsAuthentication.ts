import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';
import type { TeamInvitationPostAuthContinuationV1 } from '@happier-dev/protocol/teams/invitation';

import { ensureSameServiceHomeEntryInTx, type SameServiceHomeEntryPreparation } from "@/app/accountDirectory/accountDirectoryService";
import { isAuthSignupProviderEnabled } from "@/app/auth/authPolicy";
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { qualifyTeamAuthenticationInTx } from "@/app/auth/entry/qualifyTeamAuthentication";
import { resolveTeamAuthenticationPolicyInTx } from "@/app/auth/entry/resolveTeamAuthenticationPolicy";
import { auth } from "@/app/auth/auth";
import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { resolveKeylessAutoProvisionEligibility } from "@/app/auth/keyless/resolveKeylessAutoProvisionEligibility";
import { resolveMtlsHomeAdmission } from "@/app/auth/methods/mtlsHomeAdmission";
import { applyMtlsIdentityChangesInTx, linkIdentityInTx, MtlsIdentitySnapshotStaleError } from "@/app/auth/providers/accountIdentityLifecycle";
import { acceptsMtlsIdentityBinding, readMtlsMappingAdmission, resolveNewMtlsMappingAdmissionInTx, type MtlsIdentity } from "@/app/auth/providers/mtls/mtlsIdentity";
import { provisionFreshAccountInTx } from "@/app/auth/provisionFreshAccountInTx";
import { readAuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import type { HomeGovernancePolicyRecord } from "@/app/home/governance/governancePolicy";
import { projectHomeSignInEnvAfterRestart, readHomeConfigEnvAndPolicyInTx, recordFirstMtlsMappingInTx } from "@/app/home/settings/homeSettings";
import { shouldDenyPublicSignupProvisioningAction } from "@/app/integrations/publicUrl/publicSignupProvisioningPolicy";
import { requireTeamInvitationFreshAccountAdmissionReferenceInTx } from "@/app/teams/invitations/freshAccountAdmission";
import { readActiveTeamInvitationAdmissionReferenceInTx } from "@/app/teams/invitations/invitationLifecycle";
import { claimTeamInvitationPostAuthContinuationInTx } from "@/app/teams/invitations/postAuthContinuation";
import { isTeamMembershipAdmissionEnabled } from "@/app/teams/memberships/membershipService";
import type { Tx } from "@/storage/inTx";
import { acquireAccountSessionOwnerMetadataFencesInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
    consumeAcquiredMtlsAuthenticationClaimInTx,
    type AcquiredMtlsAuthenticationClaim,
    type MtlsTeamInvitationReference,
} from "./mtlsClaimCode";

export type MtlsFinalizationError = "invalid-code" | "not-eligible" | "account-disabled" | "e2ee-required" | "restore-required" | "keyed-authentication-required" | "signup-provider-disabled";

export class MtlsFinalizationAbort extends Error {
    constructor(readonly code: MtlsFinalizationError, readonly teamInvitation?: true) {
        super(code);
        this.name = "MtlsFinalizationAbort";
    }
}

function abort(code: MtlsFinalizationError): never {
    throw new MtlsFinalizationAbort(code);
}

export async function isMtlsAcceptedByCurrentTeamPolicyInTx(
    tx: Tx,
    team: Readonly<{ id: string; authenticationPolicy: unknown }>,
    invitation: boolean,
): Promise<boolean> {
    try {
        const { env, homeGovernancePolicy } = await readHomeConfigEnvAndPolicyInTx(tx);
        const policy = await resolveTeamAuthenticationPolicyInTx(tx, {
            env,
            homeGovernancePolicy,
            teamId: team.id,
            policy: team.authenticationPolicy,
            ...(invitation ? { admission: { kind: "team_invitation" as const } } : {}),
        });
        if (policy.resolution.status === "inherit") return true;
        return policy.resolution.status === "restricted"
            && policy.resolution.choices.some((choice) => choice.availability === "usable"
                && choice.reference.kind === "home_method"
                && choice.reference.methodId.trim().toLowerCase() === "mtls");
    } catch {
        return false;
    }
}

export async function readMtlsAuthenticationIdentityInTx(tx: Tx, providerUserId: string) {
    return await tx.accountIdentity.findFirst({
        where: { provider: "mtls", providerUserId },
        select: { id: true, accountId: true, providerUserId: true, providerLogin: true, profile: true, eligibilityStatus: true },
    });
}

export async function readMtlsAuthenticationAccountInTx(tx: Tx, accountId: string) {
    return await tx.account.findUnique({
        where: { id: accountId },
        select: { status: true, publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true },
    });
}

export type PreparedExistingMtlsSignIn = Readonly<{
    identity: NonNullable<Awaited<ReturnType<typeof readMtlsAuthenticationIdentityInTx>>>;
    account: NonNullable<Awaited<ReturnType<typeof readMtlsAuthenticationAccountInTx>>>;
}>;

export type MtlsInvitationRestore = Readonly<{
    restoreRequired: true;
    teamInvitationContinuation: TeamInvitationPostAuthContinuationV1;
}>;

export async function retainMtlsTeamInvitationInTx(
    tx: Tx,
    claim: AcquiredMtlsAuthenticationClaim,
    invitation: MtlsTeamInvitationReference,
    accountId: string,
): Promise<TeamInvitationPostAuthContinuationV1> {
    const claimed = await claimTeamInvitationPostAuthContinuationInTx(tx, {
        reference: claim.key,
        expectedValue: claim.value,
        accountId,
        invitation,
    });
    if (!claimed) abort("invalid-code");
    return claimed.continuation;
}

export async function prepareExistingMtlsSignInInTx(
    tx: Tx,
    input: Readonly<{
        current: PreparedExistingMtlsSignIn["identity"];
        identity: MtlsIdentity;
        restoreExisting: boolean;
        confirmNew?: boolean;
        directory?: boolean;
        claim?: AcquiredMtlsAuthenticationClaim;
    }>,
): Promise<PreparedExistingMtlsSignIn | MtlsInvitationRestore> {
    const { current, identity, claim } = input;
    const evidenceChanged = !input.confirmNew
        && (!isDeepStrictEqual(current.profile, identity.profile) || current.providerLogin !== identity.providerLogin);
    await acquireAccountSessionOwnerMetadataFencesInTx(tx, [current.accountId], (evidenceChanged || input.directory) ? "exclusive" : "content");
    const account = await readMtlsAuthenticationAccountInTx(tx, current.accountId);
    if (!account) abort("not-eligible");
    if (account.status !== "active") abort("account-disabled");
    const currentness = input.directory ? null : deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness?.status === "inconsistent") abort(input.restoreExisting ? "restore-required" : "not-eligible");
    if (currentness?.currentness.encryptionMode === "e2ee") {
        if (!input.restoreExisting) abort("not-eligible");
        const invitation = claim?.claim.team?.invitation;
        if (!claim || !invitation) abort("restore-required");
        if (!await readActiveTeamInvitationAdmissionReferenceInTx(tx, invitation)) abort("not-eligible");
        return {
            restoreRequired: true,
            teamInvitationContinuation: await retainMtlsTeamInvitationInTx(tx, claim, invitation, current.accountId),
        };
    }
    if (evidenceChanged) {
        try {
            await applyMtlsIdentityChangesInTx(tx, [{ current, next: identity }]);
        } catch (error) {
            if (error instanceof MtlsIdentitySnapshotStaleError) abort("not-eligible");
            throw error;
        }
    }
    return { identity: current, account };
}

export async function finalizeMtlsAuthenticationInTx(
    tx: Tx,
    params: Readonly<{
        requestIp: unknown;
        identity: MtlsIdentity;
        team?: Readonly<{
            teamId: string;
            invitation?: MtlsTeamInvitationReference;
        }>;
        claim?: AcquiredMtlsAuthenticationClaim;
        credentialKind?: "terminal";
        provisionPlain?: true;
        directory?: Readonly<{
            preparation: SameServiceHomeEntryPreparation;
            termsAcceptance?: HostedTermsAcceptance;
        }>;
        env: NodeJS.ProcessEnv;
        homeGovernancePolicy: HomeGovernancePolicyRecord;
    }>,
    prepared?: PreparedExistingMtlsSignIn,
): Promise<Readonly<{
    token: string;
    accountId: string;
    teamId?: string | null;
    teamInvitationContinuation?: TeamInvitationPostAuthContinuationV1;
}> | MtlsInvitationRestore> {
    const { env, homeGovernancePolicy, directory } = params;
    if (directory?.preparation.status === "not_dual_role"
        && directory.preparation.reason === "server_identity_mismatch") abort("not-eligible");
    if (params.team?.invitation && !await isTeamMembershipAdmissionEnabled({ tx, env })) abort("not-eligible");
    const team = params.team
        ? await tx.team.findUnique({
            where: { id: params.team.teamId },
            select: { id: true, archivedAt: true, admissionMode: true, authenticationPolicy: true },
        })
        : null;
    if (params.team && (!team || team.archivedAt !== null)) abort("not-eligible");

    const existingIdentity = prepared?.identity ?? await readMtlsAuthenticationIdentityInTx(tx, params.identity.providerUserId);
    const settings = readAuthMtlsFeatureEnv(env);
    const mapping = readMtlsMappingAdmission(env, settings);
    if (mapping === "changed") abort("not-eligible");
    const invitation = params.team?.invitation;
    if (invitation && team?.admissionMode !== "invite_only") abort("not-eligible");
    const admission = resolveMtlsHomeAdmission({
        env,
        homeAuthenticationPolicy: homeGovernancePolicy.authentication,
        ...(invitation ? { admission: { kind: "team_invitation" } } : {}),
    });
    const existingAccount = existingIdentity !== null;
    let accountId: string;
    if (existingIdentity) {
        if (!admission.keylessLogin && !admission.restoreExisting) abort("not-eligible");
        let existingAccountMode = prepared?.account.encryptionMode;
        if (!prepared) {
            if (!acceptsMtlsIdentityBinding(env, existingIdentity, params.identity, settings)) abort("not-eligible");
            const existing = await prepareExistingMtlsSignInInTx(tx, {
                current: existingIdentity,
                identity: params.identity,
                restoreExisting: admission.restoreExisting,
                claim: params.claim,
                directory: directory !== undefined,
            });
            if ("restoreRequired" in existing) return existing;
            existingAccountMode = existing.account.encryptionMode;
        }
        if (directory) {
            if (params.provisionPlain || (existingAccountMode === "e2ee"
                ? !admission.restoreExisting : !admission.keylessLogin)) abort("not-eligible");
        } else if (!admission.keylessLogin) abort("not-eligible");
        accountId = existingIdentity.accountId;
        if (directory) await ensureSameServiceHomeEntryInTx(tx, { accountId, preparation: directory.preparation, env });
    } else {
        if (directory) {
            if (!params.provisionPlain || directory.preparation.status !== "ready") abort("keyed-authentication-required");
            if (!isAuthSignupProviderEnabled(env, "mtls")) abort("signup-provider-disabled");
        }
        if (!admission.provision.plain
            || (!invitation && shouldDenyPublicSignupProvisioningAction({
                env,
                requestIp: params.requestIp,
                methodId: "mtls",
                mode: "keyless",
            }))) abort("not-eligible");
        // A fresh Plain Account starts with only this certificate. A saved gateway or
        // storage policy change can already have made that route unavailable at the next startup.
        const afterRestart = projectHomeSignInEnvAfterRestart(env, homeGovernancePolicy.authentication);
        if (afterRestart && !resolveMtlsHomeAdmission({
            env: afterRestart,
            homeAuthenticationPolicy: homeGovernancePolicy.authentication,
        }).keylessLogin) abort("not-eligible");
        const eligibility = resolveKeylessAutoProvisionEligibility(env);
        if (!eligibility.ok) abort(eligibility.error);
        const newMapping = await resolveNewMtlsMappingAdmissionInTx(tx, env, settings, params.identity.profile, mapping);
        if (newMapping === "inherited") abort("not-eligible");
        if (!directory && !params.provisionPlain) {
            if (invitation && params.claim && !await readActiveTeamInvitationAdmissionReferenceInTx(tx, invitation)) abort("invalid-code");
            throw new MtlsFinalizationAbort("keyed-authentication-required", invitation ? true : undefined);
        }
        if (newMapping === "first_link") await recordFirstMtlsMappingInTx(tx, settings);
        accountId = randomUUID();
        await provisionFreshAccountInTx(tx, {
            insertSemantics: { kind: "must_create", accountId },
            publicKey: null,
            encryptionMode: eligibility.encryptionMode,
            ...(directory ? {
                directoryPreparation: directory.preparation,
                requireSameServiceHomeEntry: true,
                ...(directory.termsAcceptance ? { termsAcceptance: directory.termsAcceptance } : {}),
            } : {}),
            ...(invitation ? { teamInvitationTeamId: invitation.teamId } : {}),
            identityConnection: {
                connectInTx: async (identityTx) => await linkIdentityInTx(identityTx, {
                    accountId,
                    provider: "mtls",
                    providerUserId: params.identity.providerUserId,
                    providerLogin: params.identity.providerLogin,
                    profile: params.identity.profile,
                    showOnProfile: false,
                }),
            },
        });
    }

    if (team && !params.team?.invitation) {
        const qualification = await qualifyTeamAuthenticationInTx(tx, {
            env,
            homeGovernancePolicy,
            team,
            accountId,
            verifiedCredentialEvidence: [{ kind: "home_method", methodId: "mtls" }],
            operationContext: { kind: "present_user" },
        });
        if (qualification.status !== "satisfied") abort("not-eligible");
    }

    let pendingSeat = false;
    if (invitation) {
        if (existingAccount) {
            if (!await readActiveTeamInvitationAdmissionReferenceInTx(tx, invitation)) abort("not-eligible");
        } else {
            const admitted = await requireTeamInvitationFreshAccountAdmissionReferenceInTx(tx, {
                ...invitation,
                accountId,
            });
            if (admitted.teamId !== invitation.teamId) abort("not-eligible");
            pendingSeat = admitted.outcome === "seat_pending";
        }
    }

    const kind = directory ? "account_directory" : params.credentialKind ?? "account";
    const token = await auth.createTokenInTx(tx, accountId, undefined, { signIn: "new", signInMethod: "mtls",
        kind,
        authority: AUTH_TOKEN_KIND_AUTHORITIES[kind],
        authenticationEvidence: [{ kind: "home_method", methodId: "mtls" }],
    });

    let teamInvitationContinuation: TeamInvitationPostAuthContinuationV1 | undefined;
    if (params.claim && invitation && (existingAccount || pendingSeat)) {
        teamInvitationContinuation = await retainMtlsTeamInvitationInTx(tx, params.claim, invitation, accountId);
    } else if (params.claim && !await consumeAcquiredMtlsAuthenticationClaimInTx(tx, params.claim)) {
        abort("invalid-code");
    }

    return {
        token,
        accountId,
        ...(team ? { teamId: pendingSeat ? null : team.id } : {}),
        ...(teamInvitationContinuation ? { teamInvitationContinuation } : {}),
    };
}
