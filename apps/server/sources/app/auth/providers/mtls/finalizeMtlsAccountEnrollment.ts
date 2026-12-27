import * as privacyKit from 'privacy-kit';
import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';
import { createMtlsAccountEnrollmentContinuationV1, type KeyChallengeProofSuite } from '@happier-dev/protocol/auth/keyChallenge';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { randomUUID } from 'node:crypto';

import { auth } from '@/app/auth/auth';
import { qualifyTeamAuthenticationInTx } from '@/app/auth/entry/qualifyTeamAuthentication';
import { readAccountContinuationProof } from '@/app/auth/keyChallengeV2';
import { resolveMtlsHomeAdmission } from "@/app/auth/methods/mtlsHomeAdmission";
import { linkIdentityInTx, ProviderAlreadyLinkedError } from '@/app/auth/providers/accountIdentityLifecycle';
import { provisionFreshAccountInTx } from '@/app/auth/provisionFreshAccountInTx';
import { deriveAccountEncryptionCurrentnessFromRow, verifyAccountContentKeyBinding, type VerifiedAccountContentKeyBinding } from '@/app/encryption/accountContentKeyAdmission';
import { acquireAccountSessionOwnerMetadataFencesInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { readAuthMtlsFeatureEnv, type AuthMtlsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import type { HomeGovernancePolicyRecord } from '@/app/home/governance/governancePolicy';
import { recordFirstMtlsMappingInTx } from '@/app/home/settings/homeSettings';
import { shouldDenyPublicSignupProvisioningAction } from '@/app/integrations/publicUrl/publicSignupProvisioningPolicy';
import { requireTeamInvitationFreshAccountAdmissionReferenceInTx } from '@/app/teams/invitations/freshAccountAdmission';
import { isTeamMembershipAdmissionEnabled } from '@/app/teams/memberships/membershipService';
import type { Tx } from '@/storage/inTx';
import { isPrismaErrorCode } from '@/storage/prisma';

import {
    MtlsFinalizationAbort,
    prepareExistingMtlsIdentityForSignInInTx,
    readMtlsAuthenticationAccountInTx,
    readMtlsAuthenticationIdentityInTx,
    type PreparedExistingMtlsSignIn,
} from './finalizeMtlsAuthentication';
import { consumeAcquiredMtlsAuthenticationClaimInTx, type AcquiredMtlsAuthenticationClaim, type MtlsTeamInvitationReference } from './mtlsClaimCode';
import { acceptsMtlsIdentityBinding, readMtlsMappingAdmission, resolveNewMtlsMappingAdmissionInTx, type MtlsIdentity } from './mtlsIdentity';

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
    mode: 'sign_in_existing' | 'confirm_new',
): Promise<
    | { kind: 'existing_plain'; prepared: PreparedExistingMtlsSignIn }
    | { kind: 'new_enrollment'; firstMapping?: Pick<AuthMtlsFeatureEnv, 'identitySource' | 'forwardedFormat'> }
> {
    const { env, homeGovernancePolicy, requestIp, identity } = context;
    const invitation = context.team?.invitation;
    const settings = readAuthMtlsFeatureEnv(env);
    const mapping = readMtlsMappingAdmission(env, settings);
    if (mapping === 'changed') throw new MtlsFinalizationAbort('not-eligible');
    const admission = resolveMtlsHomeAdmission({
        env,
        homeAuthenticationPolicy: homeGovernancePolicy.authentication,
        ...(invitation ? { admission: { kind: 'team_invitation' } } : {}),
    });
    const existing = await readMtlsAuthenticationIdentityInTx(tx, identity.providerUserId);
    if (existing) {
        if (!acceptsMtlsIdentityBinding(env, existing, identity, settings)) throw new MtlsFinalizationAbort('not-eligible');
        if (mode === 'sign_in_existing') {
            // Choose the fence before reading Account state. Refreshing changed certificate
            // evidence requires exclusive admission, and rolls back if sign-in is refused.
            await prepareExistingMtlsIdentityForSignInInTx(tx, existing, identity);
        } else {
            await acquireAccountSessionOwnerMetadataFencesInTx(tx, [existing.accountId], 'content');
        }
        const account = await readMtlsAuthenticationAccountInTx(tx, existing.accountId);
        if (!account) throw new MtlsFinalizationAbort('not-eligible');
        if (account.status !== 'active') throw new MtlsFinalizationAbort('account-disabled');
        const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
        if (currentness.status === 'inconsistent' || currentness.currentness.encryptionMode === 'e2ee') {
            if (admission.restoreExisting) throw new MtlsFinalizationAbort('restore-required');
            throw new MtlsFinalizationAbort('not-eligible');
        }
        if (mode === 'confirm_new') throw new MtlsEnrollmentIdentityUnavailable();
        return { kind: 'existing_plain', prepared: { identity: existing, account } };
    }

    if (!admission.provision.e2ee || (!invitation && shouldDenyPublicSignupProvisioningAction({
        env, requestIp, methodId: 'mtls', mode: 'keyed',
    }))) throw new MtlsFinalizationAbort('not-eligible');

    const newMapping = await resolveNewMtlsMappingAdmissionInTx(tx, env, settings, identity.profile, mapping);
    if (newMapping === 'inherited') throw new MtlsFinalizationAbort('not-eligible');
    return { kind: 'new_enrollment', ...(newMapping === 'first_link' ? { firstMapping: settings } : {}) };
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
        credentialKind?: 'terminal';
    }>,
): Promise<Readonly<{ token: string; teamId?: string | null; teamInvitationContinuation?: undefined }>> {
    const { env, homeGovernancePolicy, identity } = context;
    const invitation = context.team?.invitation;
    const admission = await resolveMtlsAccountEnrollmentInTx(tx, context, 'confirm_new');
    if (admission.kind !== 'new_enrollment') throw new MtlsEnrollmentIdentityUnavailable();

    let locator: ReturnType<typeof privacyKit.decodeBase64>;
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

    const kind = input.credentialKind ?? 'account';
    const proof = await readAccountContinuationProof({
        challengeId: input.challengeId,
        operation: createMtlsAccountEnrollmentContinuationV1(input.code),
        credentialKind: kind,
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

    if (admission.firstMapping) await recordFirstMtlsMappingInTx(tx, admission.firstMapping);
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

    const token = await auth.createKeyChallengeTokenInTx(tx, accountId, undefined, {
        signIn: 'new', signInMethod: 'mtls', kind, authority: AUTH_TOKEN_KIND_AUTHORITIES[kind],
        authenticationEvidence,
    });
    return { token, ...(team ? { teamId: joined && joined.outcome === 'seat_pending' ? null : team.id } : {}) };
}
