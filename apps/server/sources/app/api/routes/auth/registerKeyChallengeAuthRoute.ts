import { readBearerCredential } from "@/app/api/utils/verifyRequestPrincipal";
import * as privacyKit from "privacy-kit";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod/mini";
import { db } from "@/storage/db";
import { AccountSignInMissingError, auth } from "@/app/auth/auth";
import {
    resolveAuthKeyChallengeV2Requirement,
    resolveAuthPolicyFromEnv,
} from "@/app/auth/authPolicy";
import { enforceLoginEligibility } from "@/app/auth/enforceLoginEligibility";
import type { LoginEligibilityResult } from "@/app/auth/loginEligibilityResult";
import { type Fastify } from "../../types";
import { readAuthFeatureEnv, readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';
import { AUTH_KEY_CHALLENGE_V2_ERROR_CODES } from '@happier-dev/protocol/auth/errors';
import { createKeyChallengeProofSigningInputV3, KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH, KeyChallengeAuthRequestSchema, KeyChallengeV2IssueRequestSchema, KeyChallengeV2IssueResponseSchema, createExpectedAccountKeyChallengeSigningInputV1, isKeyChallengeV2AuthRequest } from '@happier-dev/protocol/auth/keyChallenge';
import { resolveEffectiveDefaultAccountEncryptionMode } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import { shouldDenyPublicSignupProvisioningAction } from "@/app/integrations/publicUrl/publicSignupProvisioningPolicy";
import {
    admitAccountContentKey,
    readAccountPqRecipientEnrollmentInTx,
    deriveAccountEncryptionCurrentnessFromRow,
    isAccountContentKeyBindingRecoveryRequired,
    verifyAccountContentKeyBinding,
    type VerifiedAccountContentKeyBinding,
} from "@/app/encryption/accountContentKeyAdmission";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import {
    ensureSameServiceHomeEntryInTx,
    prepareSameServiceHomeEntry,
} from "@/app/accountDirectory/accountDirectoryService";
import { accountDirectoryAuthErrorHandler } from "@/app/accountDirectory/accountDirectoryErrors";
import { inTx, type Tx } from "@/storage/inTx";
import { FreshAccountProvisionAbort, provisionFreshAccountInTx } from "@/app/auth/provisionFreshAccountInTx";
import {
    isEffectiveHomeAuthMethodActionEnabled,
    isEffectiveHomeAuthMethodActionEnabledInTx,
    resolveEffectiveHomeAuthMethodsInTx,
} from "@/app/auth/methods/effectiveHomeAuthMethods";
import {
    TeamInvitationAcceptanceAbort,
} from "@/app/teams/invitations/accept";
import {
    readAdmittedTeamId,
    requireTeamInvitationFreshAccountAdmissionInTx,
    resolveTeamInvitationFreshAccountAdmissionReferenceInTx,
    TeamInvitationFreshAccountAdmissionAbort,
} from "@/app/teams/invitations/freshAccountAdmission";
import { isTeamMembershipAdmissionEnabled } from "@/app/teams/memberships/membershipService";

import {
    issueKeyChallengeV2,
    readKeyChallengeV2ForLogin,
    consumeLoginKeyChallengeV2,
    decodeVerifiedNativePasswordEvidenceV1,
    type VerifiedNativePasswordEvidenceV1,
    verifyAccountKeyChallengeProof,
} from "@/app/auth/keyChallengeV2";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { readHomeGovernancePolicyInTx } from "@/app/home/governance/governancePolicy";
import { readRequestHomeEnv, readRequestHomeGovernancePolicy } from "@/app/home/settings/requestHomeEnv";
export { resolveStableKeyChallengeV2AudienceOrigin } from "@/app/auth/keyChallengeV2";

class InvalidAccountKeyChallengeProof extends Error {}

const KeyChallengeV2UnavailableResponseSchema = z.object({
    error: z.literal(AUTH_KEY_CHALLENGE_V2_ERROR_CODES.unavailable),
});
const KeyChallengeV2RequiredResponseSchema = z.object({
    error: z.literal(AUTH_KEY_CHALLENGE_V2_ERROR_CODES.required),
});
const KeyChallengeAuthResponseSchemas: Record<number, z.ZodMiniType> = {
    426: KeyChallengeV2RequiredResponseSchema,
};

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
    return left.byteLength === right.byteLength
        && timingSafeEqual(
            Buffer.from(
                left.buffer,
                left.byteOffset,
                left.byteLength,
            ),
            Buffer.from(
                right.buffer,
                right.byteOffset,
                right.byteLength,
            ),
        );
}

/**
 * The one answer this route gives to a refused login-eligibility verdict.
 *
 * Both arms of `/v1/auth` — the incumbent device signing for its expected
 * Account and the keyless arm — reach the same enforcement owner, so they must
 * report it identically. Only the `401` verdict is flattened into the neutral
 * invalid-token message; a retryable `503 upstream_error` reaches the client as
 * itself, because a transient provider/catalog outage must not send a proven
 * device through its sign-out and recovery owner.
 */
function sendLoginEligibilityFailure<Sent>(
    reply: Readonly<{ code: (statusCode: number) => { send: (payload: unknown) => Sent } }>,
    eligibility: Extract<LoginEligibilityResult, { ok: false }>,
): Sent {
    if (eligibility.statusCode === 401) return reply.code(401).send({ error: "Invalid token" });
    if (eligibility.statusCode === 403 && eligibility.error === "provider-required") {
        return reply.code(403).send({ error: "provider-required", provider: eligibility.provider });
    }
    return reply.code(eligibility.statusCode).send({ error: eligibility.error });
}

export function registerKeyChallengeAuthRoute(app: Fastify): void {
    registerKeyChallengeAuthRoutesForPurpose(app, {
        challengePath: "/v1/auth/challenge",
        redeemPath: "/v1/auth",
        tokenKind: "account",
    });
    // Directory recovery-key admission is not the native Home password
    // finalizer. Retain its deployment restriction while the shared Home
    // protocol remains reachable for independently enabled native admission.
    if (readAuthFeatureEnv(process.env).loginKeyChallengeEnabled) {
        registerKeyChallengeAuthRoutesForPurpose(app, {
            challengePath: "/v1/auth/account-directory/challenge",
            redeemPath: "/v1/auth/account-directory",
            tokenKind: "account_directory",
        });
    }
}

type KeyChallengeRoutePurpose = Readonly<{
    challengePath: string;
    redeemPath: string;
    tokenKind: "account" | "account_directory";
}>;

function registerKeyChallengeAuthRoutesForPurpose(
    app: Fastify,
    purpose: KeyChallengeRoutePurpose,
): void {
    app.post(purpose.challengePath, {
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "auth.keyChallenge.issue"),
        },
        schema: {
            body: KeyChallengeV2IssueRequestSchema,
            response: {
                200: KeyChallengeV2IssueResponseSchema,
                503: KeyChallengeV2UnavailableResponseSchema,
            },
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const challenge = await issueKeyChallengeV2({
            purpose: purpose.tokenKind,
            expectedAccountId: request.body.expectedAccountId,
            continuation: request.body.continuation,
            env: requestHomeEnv,
        });
        if (!challenge) {
            return reply.code(503).send({ error: AUTH_KEY_CHALLENGE_V2_ERROR_CODES.unavailable });
        }
        return reply.send(challenge);
    });

    app.post(purpose.redeemPath, {
        bodyLimit: 8192,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "auth.keyChallenge.redeem"),
        },
        schema: {
            body: KeyChallengeAuthRequestSchema,
            response: KeyChallengeAuthResponseSchemas,
        },
        errorHandler: accountDirectoryAuthErrorHandler,
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const authRequest = request.body;
        const isV2AuthRequest = isKeyChallengeV2AuthRequest(authRequest);
        const tokenKind = purpose.tokenKind === "account" && isV2AuthRequest && authRequest.credentialKind === "terminal"
            ? "terminal" : purpose.tokenKind;
        if (!isV2AuthRequest && purpose.tokenKind === "account_directory") {
            return reply.code(426).send({ error: AUTH_KEY_CHALLENGE_V2_ERROR_CODES.required });
        }
        const tweetnacl = (await import("tweetnacl")).default;
        if (String(authRequest.publicKey).length > 512) {
            return reply.code(401).send({ error: 'Invalid public key' });
        }
        let publicKey: ReturnType<typeof privacyKit.decodeBase64>;
        try {
            publicKey = privacyKit.decodeBase64(authRequest.publicKey);
        } catch {
            return reply.code(401).send({ error: 'Invalid public key' });
        }
        if (authRequest.signature.length > KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH) {
            return reply.code(401).send({ error: 'Invalid signature' });
        }
        let signature: Uint8Array;
        try {
            signature = privacyKit.decodeBase64(authRequest.signature);
        } catch {
            return reply.code(401).send({ error: 'Invalid signature' });
        }
        if (publicKey.length !== tweetnacl.sign.publicKeyLength) {
            return reply.code(401).send({ error: 'Invalid public key' });
        }
        const proofSuite = isV2AuthRequest ? authRequest.proofSuite : "ed25519";
        let signingInput: Uint8Array;
        let v2ChallengeId: string | null = null;
        // Server-owned evidence written by a native verifier when it issued this
        // exact Account-bound challenge. It is not request input, so a caller
        // holding only the recovery secret cannot mint password provenance.
        let verifiedNativePasswordEvidence: VerifiedNativePasswordEvidenceV1 | null = null;
        let challengeExpectedAccountId: string | null = null;
        if (isV2AuthRequest) {
            const challenge = await readKeyChallengeV2ForLogin({
                challengeId: authRequest.challengeId,
                expectedAccountId: authRequest.expectedAccountId,
                purpose: purpose.tokenKind,
                env: requestHomeEnv,
            });
            if (!challenge) {
                return reply.code(401).send({ error: 'Invalid signature' });
            }
            const challengeFacts = {
                challengeId: challenge.id,
                nonce: challenge.nonce,
                issuedAt: challenge.issuedAt.toISOString(),
                expiresAt: challenge.expiresAt.toISOString(),
                audience: {
                    origin: challenge.audienceOrigin,
                    serverIdentityId: challenge.audienceServerIdentityId,
                },
                ...(challenge.expectedAccountId
                    ? { expectedAccountId: challenge.expectedAccountId }
                    : {}),
                ...(authRequest.requireExistingAccount
                    ? { requireExistingAccount: true as const }
                    : {}),
            };
            signingInput = createKeyChallengeProofSigningInputV3({
                proofSuite,
                purpose: purpose.tokenKind,
                credentialKind: tokenKind,
                locator: publicKey,
                challenge: challengeFacts,
            });
            v2ChallengeId = challenge.id;
            verifiedNativePasswordEvidence =
                decodeVerifiedNativePasswordEvidenceV1(challenge.verifiedNativeMethodId);
            challengeExpectedAccountId = challenge.expectedAccountId;
        } else {
            // COMPAT(key-challenge-v1): retain the raw assertion while an immutable supported
            // stable/preview client artifact or the current remote-dev predecessor can emit it.
            // Remove only after that release frontier no longer needs v1; clients do not
            // advertise their challenge version. Return the typed update requirement here then.
            if (resolveAuthKeyChallengeV2Requirement(requestHomeEnv)) {
                return reply.code(426).send({ error: AUTH_KEY_CHALLENGE_V2_ERROR_CODES.required });
            }
            if (String(authRequest.challenge).length > 4096) {
                return reply.code(401).send({ error: 'Invalid signature' });
            }
            let challenge: Uint8Array;
            try {
                challenge = privacyKit.decodeBase64(authRequest.challenge);
            } catch {
                return reply.code(401).send({ error: 'Invalid signature' });
            }
            signingInput = authRequest.expectedAccountId
                ? createExpectedAccountKeyChallengeSigningInputV1({
                    challenge,
                    expectedAccountId: authRequest.expectedAccountId,
                })
                : challenge;
        }
        const publicKeyHex = privacyKit.encodeHex(publicKey);
        const signingAccount = await db.account.findUnique({
            where: { publicKey: publicKeyHex },
            select: {
                id: true,
                publicKey: true,
                encryptionMode: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
                pqSigningPublicKey: true,
            },
        });
        const verifiedPqSigningKey = signingAccount?.pqSigningPublicKey ?? null;
        if ((authRequest.expectedAccountId && signingAccount?.id !== authRequest.expectedAccountId)
            || !await verifyAccountKeyChallengeProof({
                proofSuite, signingInput, signature, locator: publicKey, pqSigningPublicKey: verifiedPqSigningKey,
            })) {
            return reply.code(401).send({ error: 'Invalid signature' });
        }
        // Signature bytes are checked once. A different enrolled verifier or
        // locator cannot inherit the result while the request waits for the fence.
        async function claimAccountProofInTx(tx: Tx, accountId: string) {
            const current = await tx.account.findUnique({
                where: { id: accountId },
                select: { publicKey: true, pqSigningPublicKey: true, encryptionMode: true },
            });
            if (current?.publicKey !== publicKeyHex
                || (verifiedPqSigningKey === null
                    ? current.pqSigningPublicKey !== null
                    : current.pqSigningPublicKey === null || !bytesEqual(verifiedPqSigningKey, current.pqSigningPublicKey))
                || (v2ChallengeId && !await consumeLoginKeyChallengeV2(tx, v2ChallengeId))) {
                throw new InvalidAccountKeyChallengeProof();
            }
            return current;
        }

        const requiredExistingAccount =
            isV2AuthRequest
            && authRequest.requireExistingAccount
            && !authRequest.expectedAccountId
                ? signingAccount
                : null;
        if (
            isV2AuthRequest
            && authRequest.requireExistingAccount
            && !authRequest.expectedAccountId
            && !requiredExistingAccount
        ) {
            // Restore and refresh carry the existing-Account intent: a proven key that matches
            // no Account here is refused with its typed cause and never provisions one.
            return reply.code(401).send({ error: "account-not-found" });
        }

        // Defensive: /v1/auth is often the first route hit on a fresh server, and some
        // dev/test entrypoints may register routes without going through startServer().
        // Ensure auth is initialized before issuing tokens.
        await auth.init();

        const authPolicy = resolveAuthPolicyFromEnv(requestHomeEnv);

        let contentKeyBinding: VerifiedAccountContentKeyBinding | null = null;
        if (request.body.contentPublicKey && request.body.contentPublicKeySig) {
            let contentPublicKey: Uint8Array;
            let contentPublicKeySignature: Uint8Array;
            try {
                contentPublicKey = privacyKit.decodeBase64(request.body.contentPublicKey);
                contentPublicKeySignature = privacyKit.decodeBase64(
                    request.body.contentPublicKeySig,
                );
            } catch {
                if (request.body.expectedAccountId) {
                    return reply.code(401).send({
                        error: "Invalid token",
                    });
                }
                return reply.code(400).send({ error: 'Invalid content key encoding' });
            }
            contentKeyBinding = verifyAccountContentKeyBinding({
                accountSigningPublicKey: publicKey,
                contentPublicKey,
                contentPublicKeySignature,
            });
            if (!contentKeyBinding) {
                if (request.body.expectedAccountId) {
                    return reply.code(401).send({
                        error: "Invalid token",
                    });
                }
                return reply.code(400).send({ error: 'Invalid contentPublicKeySig' });
            }
        }

        async function prepareDirectorySignInHome() {
            if (purpose.tokenKind !== "account_directory") return null;
            const preparation = await prepareSameServiceHomeEntry({});
            if (preparation.status === "not_dual_role" && preparation.reason === "server_identity_mismatch") {
                throw new Error("Same-service Home descriptor identity mismatch");
            }
            return preparation;
        }

        if (request.body.expectedAccountId) {
            const expectedAccount = signingAccount;
            const expectedCurrentness =
                expectedAccount
                    ? deriveAccountEncryptionCurrentnessFromRow(
                        expectedAccount,
                    )
                    : null;
            if (
                !expectedAccount
                || expectedAccount.id
                    !== request.body.expectedAccountId
                || expectedAccount.publicKey !== publicKeyHex
                || expectedCurrentness?.status !== "ready"
                // A Plain Account's key proves who signs in. It has no current content key to match.
                || (expectedCurrentness.currentness.encryptionMode === "e2ee" && (
                    (contentKeyBinding === null && proofSuite !== "ml-dsa-65")
                    || !expectedCurrentness.currentness
                        .contentPublicKey
                    || !expectedCurrentness.currentness
                        .contentPublicKeySignature
                    || (contentKeyBinding !== null && (!bytesEqual(
                        expectedCurrentness.currentness.contentPublicKey,
                        contentKeyBinding.contentPublicKey,
                    ) || !bytesEqual(
                        expectedCurrentness.currentness.contentPublicKeySignature,
                        contentKeyBinding.contentPublicKeySignature,
                    )))
                ))
            ) {
                return reply.code(401).send({
                    error: "Invalid token",
                });
            }
            const eligibility = await enforceLoginEligibility({
                accountId: expectedAccount.id,
                readEnv: async () => requestHomeEnv,
            });
            if (!eligibility.ok) {
                return sendLoginEligibilityFailure(reply, eligibility);
            }
            // The challenge carried password evidence only if a native verifier
            // issued it for this exact Account after proving the factor. Every
            // ordinary check above — signature, currentness, one-time
            // consumption, expected Account, content-key binding — has already
            // passed, so the stamp records what was actually verified.
            const bearer = readBearerCredential(request.headers.authorization);
            const incumbent = bearer && purpose.tokenKind === "account" && tokenKind === "account"
                ? await auth.verifyTokenForRoute(bearer)
                    ?? await auth.verifyExpiredAccountTokenForKeyChallengeReplacement(bearer)
                : null;
            if (bearer && (!incumbent || incumbent.userId !== expectedAccount.id || incumbent.authTokenKind !== "account")) {
                return reply.code(401).send({ error: "Invalid token" });
            }
            const signIn = incumbent
                ? { replaces: { signInId: incumbent.signIn?.id, tokenEpoch: incumbent.tokenEpoch } }
                : "new" as const;
            const directoryHome = await prepareDirectorySignInHome();
            let token: string | null;
            try {
                token = await inTx(async (tx) => {
                    await acquireAccountSessionOwnerMetadataFenceInTx(tx, expectedAccount.id,
                        directoryHome?.status === "ready" ? "exclusive" : "content");
                    const passwordIdentity = purpose.tokenKind === "account" && verifiedNativePasswordEvidence !== null
                        ? await tx.accountIdentity.findUnique({
                            where: { accountId_provider: { accountId: expectedAccount.id, provider: "email" } },
                            select: { id: true, account: { select: { AccountPasswordCredential: { select: { revision: true } } } } },
                        })
                        : null;
                    const verifiedMethodId =
                        verifiedNativePasswordEvidence !== null
                        && passwordIdentity?.id === verifiedNativePasswordEvidence.nativeIdentityId
                        && passwordIdentity.account.AccountPasswordCredential?.revision === verifiedNativePasswordEvidence.credentialRevision
                        && challengeExpectedAccountId === expectedAccount.id
                            ? "email_password"
                            : "key_challenge";
                    if (purpose.tokenKind === "account" && !await isEffectiveHomeAuthMethodActionEnabledInTx(tx, {
                        env: requestHomeEnv,
                        methodId: verifiedMethodId,
                        actionId: "login",
                        mode: "keyed",
                    })) return null;
                    const claimed = await claimAccountProofInTx(tx, expectedAccount.id);
                    if (claimed.encryptionMode !== expectedAccount.encryptionMode) throw new InvalidAccountKeyChallengeProof();
                    if (contentKeyBinding === null && claimed.encryptionMode === "e2ee") {
                        // Only the admitted rotated binding can rejoin without the immutable predecessor attestation.
                        const proof = await readAccountPqRecipientEnrollmentInTx(tx, expectedAccount.id);
                        if (proof?.binding.v !== 2) throw new InvalidAccountKeyChallengeProof();
                    }
                    if (directoryHome) {
                        await ensureSameServiceHomeEntryInTx(tx, { accountId: expectedAccount.id, preparation: directoryHome });
                    }
                    return auth.createKeyChallengeTokenInTx(tx, expectedAccount.id, undefined, { signIn, signInMethod: verifiedMethodId,
                        kind: tokenKind,
                        authority: AUTH_TOKEN_KIND_AUTHORITIES[tokenKind],
                        authenticationEvidence: [{ kind: "home_method", methodId: verifiedMethodId }],
                    });
                }, {
                    // Credential proof and current Home login policy must describe one token-admission snapshot.
                    // A directory sign-in reads no login policy, and its entry writer rereads under exclusive Account admission.
                    isolationLevel: directoryHome?.status === "ready" ? "ReadCommitted" : "Serializable",
                });
            } catch (error) {
                if (error instanceof InvalidAccountKeyChallengeProof) return reply.code(401).send({ error: "Invalid signature" });
                if (error instanceof AccountSignInMissingError) return reply.code(401).send({ error: "Invalid token" });
                throw error;
            }
            if (!token) return reply.code(403).send({ error: "method_not_available" });
            return reply.send({
                success: true,
                token,
            });
        }

        const encryptionFeatureEnv = readEncryptionFeatureEnv(requestHomeEnv);
        const effectiveDefaultEncryptionMode = resolveEffectiveDefaultAccountEncryptionMode(
            encryptionFeatureEnv.storagePolicy,
            encryptionFeatureEnv.defaultAccountMode,
        );

        const existingAccount = signingAccount;
        const teamInvitationAdmission = purpose.tokenKind === "account"
            && !existingAccount
            && request.body.admission?.kind === "team_invitation"
                ? request.body.admission
                : null;
        if (teamInvitationAdmission && !await isTeamMembershipAdmissionEnabled({ env: requestHomeEnv })) {
            return reply.code(403).send({ error: "signup-disabled" });
        }
        if (purpose.tokenKind === "account" && !await isEffectiveHomeAuthMethodActionEnabled({
            env: requestHomeEnv,
            methodId: "key_challenge",
            actionId: existingAccount ? "login" : "provision",
            mode: "keyed",
            homeGovernancePolicy: await readRequestHomeGovernancePolicy(request),
            ...(teamInvitationAdmission ? { admission: { kind: "team_invitation" as const } } : {}),
        })) {
            return reply.code(403).send({
                error: existingAccount ? "method_not_available" : "signup-disabled",
            });
        }
        if (!existingAccount) {
            const blocked = shouldDenyPublicSignupProvisioningAction({
                env: requestHomeEnv,
                requestIp: request.ip,
                methodId: "key_challenge",
                mode: "keyed",
            });
            if (!teamInvitationAdmission && (blocked || !authPolicy.anonymousSignupEnabled)) {
                return reply.code(403).send({ error: "signup-disabled" });
            }
        }

        let canRepairMissingE2eeContentKeyBinding = false;
        if (existingAccount) {
            const existingCurrentness =
                deriveAccountEncryptionCurrentnessFromRow(
                    existingAccount,
                );
            canRepairMissingE2eeContentKeyBinding =
                contentKeyBinding !== null
                && isAccountContentKeyBindingRecoveryRequired(
                    existingAccount,
                    existingCurrentness,
                );
            if (
                existingCurrentness.status !== "ready"
                && !canRepairMissingE2eeContentKeyBinding
            ) {
                return reply.code(401).send({
                    error: "Invalid token",
                });
            }
            const eligibility = await enforceLoginEligibility({ accountId: existingAccount.id, readEnv: async () => requestHomeEnv });
            if (!eligibility.ok) {
                return sendLoginEligibilityFailure(reply, eligibility);
            }
        }

        const sameServiceBootstrapPreparation = await prepareDirectorySignInHome();

        function mintSignInInTx(tx: Tx, accountId: string): Promise<string> {
            return auth.createKeyChallengeTokenInTx(tx, accountId, undefined, { signIn: "new", signInMethod: "key_challenge",
                kind: tokenKind,
                authority: AUTH_TOKEN_KIND_AUTHORITIES[tokenKind],
                authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
            });
        }

        let token: string | null;
        let admittedTeamId: string | null | undefined;
        if (!existingAccount) {
            try {
                ({ token, teamId: admittedTeamId } = await inTx(async (tx): Promise<{ token: string; teamId?: string | null }> => {
                    if (purpose.tokenKind === "account") {
                        if (!teamInvitationAdmission && (shouldDenyPublicSignupProvisioningAction({
                            env: requestHomeEnv,
                            requestIp: request.ip,
                            methodId: "key_challenge",
                            mode: "keyed",
                        }) || !resolveAuthPolicyFromEnv(requestHomeEnv).anonymousSignupEnabled)) {
                            throw new Error("signup-disabled");
                        }
                        // Read Home governance policy once inside this Serializable
                        // transaction and pass it into both effective-method admission
                        // and the recommended provisioning protection mode.
                        const homeAuthenticationPolicy = await readHomeGovernancePolicyInTx(tx);
                        const effectiveMethods = await resolveEffectiveHomeAuthMethodsInTx(tx, {
                            env: requestHomeEnv,
                            homeGovernancePolicy: homeAuthenticationPolicy,
                            ...(teamInvitationAdmission ? { admission: { kind: "team_invitation" as const } } : {}),
                        });
                        const keyChallengeDecision = effectiveMethods.status === "ready"
                            ? effectiveMethods.decisions.find((decision) => decision.id === "key_challenge")
                            : null;
                        const provisionAction = keyChallengeDecision?.actions.find((action) => action.id === "provision");
                        if (!provisionAction?.enabled || provisionAction.mode !== "keyed") {
                            throw new Error("signup-disabled");
                        }
                        // The Home recommendation is part of the same effective
                        // decision already used for admission. The deployment
                        // default remains the fallback only when the Home has no
                        // recommendation. This keeps direct Key Challenge and
                        // email/password provisioning on one protection contract.
                        const freshEncryptionMode = homeAuthenticationPolicy.authentication.status === "narrowed"
                            ? homeAuthenticationPolicy.authentication.policy.recommendedProvisioningMode
                                ?? effectiveDefaultEncryptionMode
                            : effectiveDefaultEncryptionMode;
                        if (freshEncryptionMode === "e2ee" && !contentKeyBinding) {
                            throw new Error("content_public_key_required");
                        }
                        const invitation = teamInvitationAdmission
                            ? await resolveTeamInvitationFreshAccountAdmissionReferenceInTx(tx, teamInvitationAdmission)
                            : null;
                        if (teamInvitationAdmission && !invitation) throw new TeamInvitationFreshAccountAdmissionAbort();
                        const account = await provisionFreshAccountInTx(tx, {
                            insertSemantics: {
                                kind: "idempotent_verified_signing_identity",
                                publicKey: publicKeyHex,
                            },
                            encryptionMode: freshEncryptionMode,
                            termsAcceptance: authRequest.termsAcceptance,
                            contentKeyBinding,
                            directoryPreparation: sameServiceBootstrapPreparation,
                            ...(invitation ? { teamInvitationTeamId: invitation.teamId } : {}),
                        });
                        await claimAccountProofInTx(tx, account.id);
                        const accepted = teamInvitationAdmission
                            ? await requireTeamInvitationFreshAccountAdmissionInTx(tx, {
                                token: teamInvitationAdmission.token,
                                accountId: account.id,
                            })
                            : null;
                        return {
                            token: await mintSignInInTx(tx, account.id),
                            ...(accepted ? { teamId: readAdmittedTeamId(accepted) } : {}),
                        };
                    }
                    const account = await provisionFreshAccountInTx(tx, {
                        insertSemantics: {
                            kind: "idempotent_verified_signing_identity",
                            publicKey: publicKeyHex,
                        },
                        encryptionMode: effectiveDefaultEncryptionMode,
                        termsAcceptance: authRequest.termsAcceptance,
                        contentKeyBinding,
                        directoryPreparation: sameServiceBootstrapPreparation,
                    });
                    await claimAccountProofInTx(tx, account.id);
                    return { token: await mintSignInInTx(tx, account.id) };
                }, { isolationLevel: "Serializable" /* Account provisioning composes Home policy, invitation/Team admission and directory preferences. */ }));
            } catch (error) {
                if (error instanceof FreshAccountProvisionAbort && error.code === 'terms_acceptance_required') {
                    return reply.code(403).send({ error: 'terms_acceptance_required' });
                }
                if (error instanceof InvalidAccountKeyChallengeProof) {
                    return reply.code(401).send({ error: "Invalid signature" });
                }
                if (error instanceof Error && error.message === "signup-disabled") {
                    return reply.code(403).send({ error: "signup-disabled" });
                }
                if (error instanceof Error && error.message === "content_public_key_required") {
                    return reply.code(400).send({ error: "content_public_key_required" });
                }
                if (error instanceof Error && error.message === "content_public_key_mismatch") {
                    return reply.code(409).send({ error: "content_public_key_mismatch" });
                }
                if (error instanceof Error && error.message === "invalid_content_public_key_binding") {
                    return reply.code(400).send({ error: "Invalid contentPublicKeySig" });
                }
                if (error instanceof TeamInvitationAcceptanceAbort
                    || error instanceof TeamInvitationFreshAccountAdmissionAbort) {
                    return reply.code(403).send({ error: "signup-disabled" });
                }
                throw error;
            }
        } else {
            try {
                token = await inTx(async (tx) => {
                    await acquireAccountSessionOwnerMetadataFenceInTx(tx, existingAccount.id,
                        canRepairMissingE2eeContentKeyBinding || sameServiceBootstrapPreparation?.status === "ready"
                            ? "exclusive" : "content");
                    if (purpose.tokenKind === "account" && !await isEffectiveHomeAuthMethodActionEnabledInTx(tx, {
                        env: requestHomeEnv,
                        methodId: "key_challenge",
                        actionId: "login",
                        mode: "keyed",
                    })) return null;
                    const claimed = await claimAccountProofInTx(tx, existingAccount.id);
                    // Legacy recovery clients also send this binding for Plain signers.
                    if (contentKeyBinding && claimed.encryptionMode === "e2ee") {
                        const admission = await admitAccountContentKey(tx, {
                            accountId: existingAccount.id,
                            contentPublicKey: contentKeyBinding.contentPublicKey,
                            contentPublicKeySignature: contentKeyBinding.contentPublicKeySignature,
                        });
                        if (admission.status === "key_mismatch") throw new Error("content_public_key_mismatch");
                        if (admission.status === "account_not_found" || admission.status === "invalid_binding") {
                            throw new Error("invalid_content_public_key_binding");
                        }
                    }
                    if (sameServiceBootstrapPreparation?.status === "ready") {
                        await ensureSameServiceHomeEntryInTx(tx, {
                            accountId: existingAccount.id,
                            preparation: sameServiceBootstrapPreparation,
                        });
                    }
                    return mintSignInInTx(tx, existingAccount.id);
                });
            } catch (error) {
                if (error instanceof InvalidAccountKeyChallengeProof) return reply.code(401).send({ error: "Invalid signature" });
                if (error instanceof Error && error.message === "content_public_key_mismatch") {
                    return reply.code(409).send({ error: "content_public_key_mismatch" });
                }
                if (error instanceof Error && error.message === "invalid_content_public_key_binding") {
                    return reply.code(400).send({ error: "Invalid contentPublicKeySig" });
                }
                throw error;
            }
        }
        if (!token) {
            return reply.code(403).send({
                error: existingAccount ? "method_not_available" : "signup-disabled",
            });
        }
        return reply.send({
            success: true,
            token,
            ...(admittedTeamId !== undefined ? { teamId: admittedTeamId } : {}),
        });
    });
}
