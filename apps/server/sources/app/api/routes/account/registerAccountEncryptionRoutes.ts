import {
    ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
    ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1,
    AccountRecipientKeyUnavailableResponseSchema,
    AccountScopedResealCompletionRequestSchema,
    AccountScopedResealCompletionResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import { completeAccountScopedResealInTx } from '@/app/encryption/completeAccountScopedReseal';
import { ARTIFACT_KEY_HANDOFF_REQUIRED_V1, ArtifactKeyHandoffRequiredResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { TeamArtifactKeyHandoffRequiredError } from '@/app/artifacts/artifactTeamCustody';
import {
    ACCOUNT_RECOVERY_HISTORY_PATH_V1,
    ACCOUNT_RECOVERY_ROTATION_PATH_V1,
    AccountRecoveryHistoryReadRequestV1Schema,
    AccountRecoveryHistoryReadResponseV1Schema,
    accountRecoveryRotationErrorResponsesV1,
    AccountRecoveryRotationRequestV1Schema,
    AccountRecoveryRotationResponseV1Schema,
} from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { applyAccountRecoveryRotation, AccountRecoveryRotationRevisionConflict, readAccountRecoveryHistoryForSignedCredentialInTx } from '@/app/encryption/applyAccountRecoveryRotation';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { InactiveAccountError } from "@/app/auth/accountStatus";
import { readDatabaseErrorCode } from '@/storage/transactionErrors';
import { z } from "zod/mini";
import { inTx } from "@/storage/inTx";
import { createServerFeatureGatePreHandler } from "@/app/features/catalog/serverFeatureGate";
import { AccountEncryptionModeResponseSchema, AccountEncryptionCurrentnessResponseSchema, AccountEncryptionCurrentnessErrorResponseSchema, AccountEncryptionModeUpdateRequestSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountPqEnrollmentConflictResponseSchema, AccountPqEnrollmentMutationRequestV1Schema,
    AccountPqEnrollmentMutationResponseV1Schema, ROTATED_E2EE_REENABLE_UNAVAILABLE } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { type Fastify } from "../../types";
import { sendJsonWithHttpEntityTag } from "@/app/api/utils/httpEntityTag";
import { updateAccountEncryptionMode } from "./updateAccountEncryptionMode";
import {
    admitAccountPqEnrollmentInTx,
    deriveAccountEncryptionCurrentnessFromRow,
    isAccountContentKeyBindingRecoveryRequired,
    readAccountResourceRecipientAdmissionsInTx,
} from "@/app/encryption/accountContentKeyAdmission";
import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { accountEncryptionCurrentnessSelect, projectAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountEncryptionCurrentness';
import {
    isPresentUserAuthTokenKind,
    PresentUserRequiredResponseSchema,
    requireNonMachinePresentUserSignIn,
    requirePresentUser,
} from "@/app/api/utils/requirePresentUser";

export function registerAccountEncryptionRoutes(app: Fastify): void {
    app.get(
        "/v1/account/encryption",
        {
            preHandler: app.authenticate,
            schema: {
                response: {
                    200: AccountEncryptionModeResponseSchema,
                    304: z.undefined(),
                    400: z.object({
                        error: z.enum([
                            "migration-required",
                            "account-encryption-recovery-required",
                        ]),
                    }),
                    500: z.object({ error: z.literal("internal") }),
                },
            },
        },
        async (request, reply) => {
            try {
                const user = await inTx(tx => tx.account.findUnique({
                    where: { id: request.userId },
                    select: {
                        encryptionMode: true,
                        encryptionModeUpdatedAt: true,
                        publicKey: true,
                        contentPublicKey: true,
                        contentPublicKeySig: true,
                    },
                }), { readOnly: true, singleStatementRead: true });
                if (!user) {
                    return reply.code(500).send({ error: "internal" });
                }

                const currentness =
                    deriveAccountEncryptionCurrentnessFromRow(user);
                if (currentness.status === "inconsistent") {
                    return reply.code(400).send({
                        error: isAccountContentKeyBindingRecoveryRequired(
                            user,
                            currentness,
                        )
                            ? "account-encryption-recovery-required"
                            : "migration-required",
                    });
                }
                return sendJsonWithHttpEntityTag(request, reply, {
                    mode: currentness.currentness.encryptionMode,
                    updatedAt: user.encryptionModeUpdatedAt.getTime(),
                });
            } catch (error) {
                if (error instanceof InactiveAccountError || readDatabaseErrorCode(error)) throw error;
                return reply.code(500).send({ error: "internal" });
            }
        },
    );

    app.get(
        ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
        {
            preHandler: app.authenticate,
            // An unrestricted API token admits its own seal rule from key-free currentness.
            config: { allowApiToken: true },
            schema: {
                querystring: z.object({ recipient: z.optional(z.string()) }),
                response: {
                    200: AccountEncryptionCurrentnessResponseSchema,
                    304: z.undefined(),
                    400: AccountEncryptionCurrentnessErrorResponseSchema,
                    500: z.object({ error: z.literal("internal") }),
                },
            },
        },
        async (request, reply) => {
            try {
                const actorAccountId = request.userId;
                const readRecipient = (request.externalActionExecutionAuthorized === true || isPresentUserAuthTokenKind(request.authTokenKind));
                const sealRead = readRecipient && request.query.recipient === ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1;
                const { user, currentness, recipient } = await inTx(async tx => {
                    const user = await tx.account.findUnique({
                        where: { id: actorAccountId },
                        select: { ...accountEncryptionCurrentnessSelect, encryptionOffStatement: true },
                    });
                    const currentness = user ? projectAccountEncryptionCurrentnessFromRow(user) : null;
                    // A seal needs the exact refusal even if no signed recipient can be returned.
                    const admission = readRecipient && user?.encryptionMode === 'e2ee' && (sealRead || currentness?.pqEnrollmentAvailable)
                        ? (await readAccountResourceRecipientAdmissionsInTx(tx, [actorAccountId])).get(actorAccountId)
                        : undefined;
                    return { user, currentness, recipient: admission };
                }, { readOnly: true, singleStatementRead: !readRecipient });
                if (!user) {
                    return reply.code(500).send({ error: "internal" });
                }
                if (currentness === null) {
                    const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(user);
                    const recipientEnvelopeReadiness = readiness.status === "available"
                        ? { status: "available" as const }
                        : readiness;
                    return reply.code(400).send(AccountEncryptionCurrentnessErrorResponseSchema.parse({
                        error: "migration-required",
                        recipientEnvelopeReadiness,
                    }));
                }
                if (sealRead && currentness.mode === 'e2ee' && recipient?.status !== 'available') {
                    return sendJsonWithHttpEntityTag(request, reply, { ...currentness,
                        recipientEnvelopeReadiness: recipient ?? { status: 'unavailable', reason: 'encryption_inconsistent' } });
                }
                return sendJsonWithHttpEntityTag(request, reply, recipient?.status === 'available' ? {
                    ...currentness,
                    signedXWingRecipient: recipient.value.signedXWingRecipient,
                    recipientEd25519Pk: recipient.value.recipientEd25519Pk,
                } : currentness.mode === 'plain' && user.encryptionOffStatement && request.authTokenKind !== 'api_token'
                    // Only the person's own devices hold the keys that open it.
                    ? { ...currentness, encryptionOffStatement: user.encryptionOffStatement }
                    : currentness);
            } catch (error) {
                if (error instanceof InactiveAccountError || readDatabaseErrorCode(error)) throw error;
                return reply.code(500).send({ error: "internal" });
            }
        },
    );

    app.post(
        ACCOUNT_RECOVERY_HISTORY_PATH_V1,
        {
            preHandler: [app.authenticate, requirePresentUser],
            schema: {
                body: AccountRecoveryHistoryReadRequestV1Schema,
                response: {
                    200: AccountRecoveryHistoryReadResponseV1Schema,
                    403: PresentUserRequiredResponseSchema,
                    404: z.strictObject({ error: z.literal('not_found') }),
                },
            },
        },
        async (request, reply) => {
            const { userId: accountId, authTokenEpoch: tokenEpoch, authSignInId: signInId } = request;
            if (tokenEpoch === undefined || !signInId) return reply.code(404).send({ error: 'not_found' });
            const history = await inTx(tx => readAccountRecoveryHistoryForSignedCredentialInTx(
                tx, { accountId, tokenEpoch, signInId }, request.body,
            ));
            return history ? reply.send(history) : reply.code(404).send({ error: 'not_found' });
        },
    );

    app.post(
        ACCOUNT_RECOVERY_ROTATION_PATH_V1,
        {
            preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
            schema: {
                body: AccountRecoveryRotationRequestV1Schema,
                response: {
                    200: AccountRecoveryRotationResponseV1Schema,
                    ...accountRecoveryRotationErrorResponsesV1,
                },
            },
        },
        async (request, reply) => {
            const { userId: accountId, authTokenEpoch: tokenEpoch, authSignInId: signInId } = request;
            if (tokenEpoch === undefined || !signInId) {
                return reply.code(404).send({ error: 'not_found' });
            }
            const env = await readRequestHomeEnv(request);
            const result = await applyAccountRecoveryRotation({
                accountId, tokenEpoch, signInId,
            }, request.body, env).catch(error => {
                if (error instanceof AccountRecoveryRotationRevisionConflict) return { status: 'credential_revision_conflict' as const };
                throw error;
            });
            switch (result.status) {
                case 'unavailable':
                    return reply.code(404).send({ error: 'not_found' });
                case 'present_user_required':
                case 'invalid_proof':
                case 'rotation_password_required':
                    return reply.code(403).send({ error: result.status });
                case 'stale_binding':
                case 'credential_revision_conflict':
                    return reply.code(409).send({ error: result.status });
                case ARTIFACT_KEY_HANDOFF_REQUIRED_V1:
                    return reply.code(409).send({ error: result.status, items: result.items });
                case 'challenge_unavailable':
                    return reply.code(503).send({ error: result.status });
                case 'rotated':
                    if (typeof app.disconnectAccountSockets === 'function') app.disconnectAccountSockets(request.userId);
                    return reply.send(result);
                default:
                    return reply.send(result);
            }
        },
    );

    app.post(
        "/v1/account/encryption/reseal/complete",
        {
            preHandler: [app.authenticate, requirePresentUser],
            schema: {
                body: AccountScopedResealCompletionRequestSchema,
                response: {
                    200: AccountScopedResealCompletionResponseSchema,
                    403: PresentUserRequiredResponseSchema,
                    409: z.strictObject({ error: z.literal("account_scoped_reseal_conflict") }),
                },
            },
        },
        async (request, reply) => {
            const completed = await inTx(tx => completeAccountScopedResealInTx(tx, request.userId, request.body));
            return completed
                ? reply.send({ accountScopedResealComplete: true })
                : reply.code(409).send({ error: "account_scoped_reseal_conflict" });
        },
    );

    const requireEncryptionOptOut = createServerFeatureGatePreHandler("encryption.accountOptOut");
    app.patch(
        "/v1/account/encryption",
        {
            bodyLimit: 12 * 1024,
            preHandler: [
                async (request, reply) => {
                    if (!("operation" in request.body)) {
                        return await requireEncryptionOptOut(request, reply);
                    }
                },
                app.authenticate,
                async (request, reply) => {
                    return "operation" in request.body
                        ? requirePresentUser(request, reply)
                        : requireNonMachinePresentUserSignIn(request, reply);
                },
            ],
            schema: {
                body: z.union([AccountEncryptionModeUpdateRequestSchema, AccountPqEnrollmentMutationRequestV1Schema]),
                response: {
                    200: z.union([AccountEncryptionModeResponseSchema, AccountPqEnrollmentMutationResponseV1Schema]),
                    409: z.union([AccountPqEnrollmentConflictResponseSchema, AccountRecipientKeyUnavailableResponseSchema, ArtifactKeyHandoffRequiredResponseV1Schema]),
                    400: z.object({
                        error: z.enum([
                            "invalid-params",
                            "migration-required",
                            "metadata_privacy_upgrade_required",
                        ]),
                    }),
                    403: PresentUserRequiredResponseSchema,
                    404: z.object({ error: z.literal("not_found") }),
                    500: z.object({ error: z.literal("internal") }),
                },
            },
        },
        async (request, reply) => {
            const body = request.body;
            try {
                if ("operation" in body) {
                    await getOrCreateServerIdentityId();
                    const result = await inTx(tx => admitAccountPqEnrollmentInTx(tx, request.userId, body));
                    if (result.status === "encryption_inconsistent") {
                        return reply.code(409).send({ error: "recipient_key_unavailable", reason: result.status });
                    }
                    if (result.status === "rotated_plain") {
                        return reply.code(409).send({ error: "account_pq_enrollment_conflict", reason: ROTATED_E2EE_REENABLE_UNAVAILABLE });
                    }
                    return result.status === "conflict"
                        ? reply.code(409).send({ error: "account_pq_enrollment_conflict" })
                        : reply.send(result);
                }
                const mode = body.mode;
                const result = await updateAccountEncryptionMode({
                    accountId: request.userId,
                    mode,
                });
                if (result.status === "account_not_found") {
                    return reply.code(500).send({ error: "internal" });
                }
                if (result.status === "migration_required") {
                    return reply.code(400).send({ error: "migration-required" });
                }
                if (
                    result.status
                    === "metadata_privacy_upgrade_required"
                ) {
                    return reply.code(400).send({
                        error: "metadata_privacy_upgrade_required",
                    });
                }
                if (result.status === "invalid_public_key") {
                    return reply.code(400).send({ error: "invalid-params" });
                }
                return reply.send({
                    mode: result.mode,
                    updatedAt: result.updatedAt,
                });
            } catch (error) {
                if (error instanceof InactiveAccountError || readDatabaseErrorCode(error)) throw error;
                if (error instanceof TeamArtifactKeyHandoffRequiredError) return reply.code(409).send({ error: error.code, items: error.items });
                return reply.code(500).send({ error: "internal" });
            }
        },
    );
}
