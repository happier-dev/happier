import * as privacyKit from 'privacy-kit';
import { createMtlsAccountEnrollmentContinuationV1, type KeyChallengeProofSuite } from '@happier-dev/protocol/auth/keyChallenge';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { TeamInvitationPostAuthContinuationV1 } from '@happier-dev/protocol/teams/invitation';
import { randomUUID } from 'node:crypto';

import { auth } from '@/app/auth/auth';
import { qualifyTeamAuthenticationInTx } from '@/app/auth/entry/qualifyTeamAuthentication';
import { readAccountContinuationProof } from '@/app/auth/keyChallengeV2';
import { isEffectiveHomeAuthMethodActionEnabledInTx } from '@/app/auth/methods/effectiveHomeAuthMethods';
import { linkIdentityInTx, ProviderAlreadyLinkedError } from '@/app/auth/providers/accountIdentityLifecycle';
import { provisionFreshAccountInTx } from '@/app/auth/provisionFreshAccountInTx';
import { deriveAccountEncryptionCurrentnessFromRow, verifyAccountContentKeyBinding, type VerifiedAccountContentKeyBinding } from '@/app/encryption/accountContentKeyAdmission';
import { acquireAccountSessionOwnerMetadataFencesInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { readAuthMtlsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import type { HomeGovernancePolicyRecord } from '@/app/home/governance/governancePolicy';
import { shouldDenyPublicSignupProvisioningAction } from '@/app/integrations/publicUrl/publicSignupProvisioningPolicy';
import { requireTeamInvitationFreshAccountAdmissionReferenceInTx } from '@/app/teams/invitations/freshAccountAdmission';
import { isTeamMembershipAdmissionEnabled } from '@/app/teams/memberships/membershipService';
import type { Tx } from '@/storage/inTx';
import { isPrismaErrorCode } from '@/storage/prisma';

import { finalizeMtlsAuthenticationInTx, MtlsFinalizationAbort } from './finalizeMtlsAuthentication';
import { consumeAcquiredMtlsAuthenticationClaimInTx, type AcquiredMtlsAuthenticationClaim, type MtlsTeamInvitationReference } from './mtlsClaimCode';
import { acceptsMtlsIdentityBinding, readMtlsMappingAdmission, type MtlsIdentity } from './mtlsIdentity';

type EnrollmentContext = Readonly<{
    env: NodeJS.ProcessEnv;
    homeGovernancePolicy: HomeGovernancePolicyRecord;
    requestIp: unknown;
    identity: MtlsIdentity;
    team?: Readonly<{ teamId: string; invitation?: MtlsTeamInvitationReference }>;
}>;

export class MtlsEnrollmentIdentityUnavailable extends Error {}

export async function resolveMtlsAccountEnrollmentInTx(
    tx: Tx,
    context: EnrollmentContext,
): Promise<{ kind: 'existing_plain'; accountId: string } | { kind: 'new_enrollment' }> {
    const { env, homeGovernancePolicy, requestIp, identity } = context;
    const invitation = context.team?.invitation;
    const settings = readAuthMtlsFeatureEnv(env);
    const mapping = readMtlsMappingAdmission(env, settings);
    if (mapping === 'changed') throw new MtlsFinalizationAbort('not-eligible');
    const existing = await tx.accountIdentity.findFirst({
        where: { provider: 'mtls', providerUserId: identity.providerUserId },
        select: { accountId: true, profile: true, providerUserId: true, eligibilityStatus: true },
    });
    if (existing) {
        if (!acceptsMtlsIdentityBinding(env, existing, identity, settings)) throw new MtlsFinalizationAbort('not-eligible');
        await acquireAccountSessionOwnerMetadataFencesInTx(tx, [existing.accountId], 'content');
        const account = await tx.account.findUnique({
            where: { id: existing.accountId },
            select: { status: true, encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true },
        });
        if (!account) throw new MtlsFinalizationAbort('not-eligible');
        if (account.status !== 'active') throw new MtlsFinalizationAbort('account-disabled');
        const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
        if (currentness.status === 'inconsistent' || currentness.currentness.encryptionMode === 'e2ee') {
            if (await isEffectiveHomeAuthMethodActionEnabledInTx(tx, {
                env, homeGovernancePolicy, methodId: 'mtls', actionId: 'connect', mode: 'keyed',
            })) throw new MtlsFinalizationAbort('restore-required');
            throw new MtlsFinalizationAbort('not-eligible');
        }
        return { kind: 'existing_plain', accountId: existing.accountId };
    }

    if (!await isEffectiveHomeAuthMethodActionEnabledInTx(tx, {
        env, homeGovernancePolicy, methodId: 'mtls', actionId: 'provision', mode: 'keyed',
        ...(invitation ? { admission: { kind: 'team_invitation' as const } } : {}),
    }) || (!invitation && shouldDenyPublicSignupProvisioningAction({
        env, requestIp, methodId: 'mtls', mode: 'keyed',
    }))) throw new MtlsFinalizationAbort('not-eligible');

    if (mapping === 'unrecorded' && await tx.accountIdentity.findFirst({ where: { provider: 'mtls' }, select: { id: true } })) {
        throw new MtlsFinalizationAbort('not-eligible');
    }
    return { kind: 'new_enrollment' };
}

export async function finalizeMtlsAccountEnrollmentInTx(
    tx: Tx,
    context: EnrollmentContext,
    claim: AcquiredMtlsAuthenticationClaim,
    input: Readonly<{
        code: string;
        challengeId: string;
        publicKey: string;
        signature: string;
        proofSuite: KeyChallengeProofSuite;
        contentPublicKey: string;
        contentPublicKeySig: string;
        termsAcceptance?: HostedTermsAcceptance;
    }>,
): Promise<Readonly<{ token: string; teamId?: string; teamInvitationContinuation?: TeamInvitationPostAuthContinuationV1 }>> {
    const { env, homeGovernancePolicy, identity } = context;
    const invitation = context.team?.invitation;
    const admission = await resolveMtlsAccountEnrollmentInTx(tx, context);
    if (admission.kind === 'existing_plain') throw new MtlsEnrollmentIdentityUnavailable();

    let locator: Uint8Array;
    let signature: Uint8Array;
    let contentKeyBinding: VerifiedAccountContentKeyBinding | null;
    try {
        locator = privacyKit.decodeBase64(input.publicKey);
        signature = privacyKit.decodeBase64(input.signature);
        contentKeyBinding = verifyAccountContentKeyBinding({
            accountSigningPublicKey: locator,
            contentPublicKey: privacyKit.decodeBase64(input.contentPublicKey),
            contentPublicKeySignature: privacyKit.decodeBase64(input.contentPublicKeySig),
        });
    } catch {
        throw new MtlsFinalizationAbort('invalid-code');
    }
    if (!contentKeyBinding) throw new MtlsFinalizationAbort('invalid-code');

    const proof = await readAccountContinuationProof({
        challengeId: input.challengeId,
        operation: createMtlsAccountEnrollmentContinuationV1(input.code),
        credentialKind: 'account',
        proofSuite: input.proofSuite,
        locator,
        signature,
        env,
        reader: tx,
    });
    if (!proof || !await proof.verify(null) || !await proof.consumeInTx(tx)) throw new MtlsFinalizationAbort('invalid-code');

    if (context.team && !await isTeamMembershipAdmissionEnabled({ tx, env })) throw new MtlsFinalizationAbort('not-eligible');
    const team = context.team ? await tx.team.findUnique({
        where: { id: context.team.teamId },
        select: { id: true, archivedAt: true, admissionMode: true, authenticationPolicy: true },
    }) : null;
    if (context.team && (!team || team.archivedAt !== null || (invitation && team.admissionMode !== 'invite_only'))) {
        throw new MtlsFinalizationAbort('not-eligible');
    }

    const accountId = randomUUID();
    const authenticationEvidence = [{ kind: 'home_method', methodId: 'mtls' }] as const;
    try {
        await provisionFreshAccountInTx(tx, {
            insertSemantics: { kind: 'must_create', accountId },
            publicKey: privacyKit.encodeHex(locator),
            encryptionMode: 'e2ee',
            contentKeyBinding,
            ...(input.termsAcceptance ? { termsAcceptance: input.termsAcceptance } : {}),
            ...(invitation ? { teamInvitationTeamId: invitation.teamId } : {}),
            identityConnection: {
                connectInTx: async identityTx => await linkIdentityInTx(identityTx, {
                    accountId, provider: 'mtls',
                    providerUserId: identity.providerUserId,
                    providerLogin: identity.providerLogin,
                    profile: identity.profile,
                    showOnProfile: false,
                }),
            },
        });
    } catch (error) {
        if (error instanceof ProviderAlreadyLinkedError) throw new MtlsFinalizationAbort('restore-required');
        if (isPrismaErrorCode(error, 'P2002')) throw new MtlsEnrollmentIdentityUnavailable();
        throw error;
    }
    if (team && !invitation) {
        const qualification = await qualifyTeamAuthenticationInTx(tx, {
            env, homeGovernancePolicy, team, accountId, verifiedCredentialEvidence: authenticationEvidence,
            operationContext: { kind: 'present_user' },
        });
        if (qualification.status !== 'satisfied') throw new MtlsFinalizationAbort('not-eligible');
    }
    const joined = invitation && await requireTeamInvitationFreshAccountAdmissionReferenceInTx(tx, {
        ...invitation, accountId,
    });
    if (joined && joined.teamId !== invitation?.teamId) throw new MtlsFinalizationAbort('not-eligible');
    if (!await consumeAcquiredMtlsAuthenticationClaimInTx(tx, claim)) throw new MtlsFinalizationAbort('invalid-code');

    const token = await auth.createTokenInTx(tx, accountId, undefined, {
        signIn: 'new', signInMethod: 'mtls', kind: 'account', authority: 'present_user',
        authenticationEvidence,
    });
    return { token, ...(team && (!joined || joined.outcome !== 'seat_pending') ? { teamId: team.id } : {}) };
}

export async function signInExistingPlainMtlsAccountInTx(
    tx: Tx,
    context: EnrollmentContext,
    accountId: string,
    claim?: AcquiredMtlsAuthenticationClaim,
) {
    const { env, homeGovernancePolicy, identity, requestIp, team } = context;
    return await finalizeMtlsAuthenticationInTx(tx, {
        env, homeGovernancePolicy, identity, requestIp, expectedAccountId: accountId, claim,
        ...(team ? { team } : {}),
    });
}
