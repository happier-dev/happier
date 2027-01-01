import {
    ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
    ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1,
    AccountEncryptionOffCiphertextSchema,
    AccountRecipientKeyUnavailableResponseSchema,
    AccountScopedResealCompletionRequestSchema,
    AccountScopedResealCompletionResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import {
    ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1,
    PlainBrokerSigningCurrentV1Schema,
    PlainBrokerSigningNominationConflictV1Schema,
    SignedPlainBrokerSigningNominationV1Schema,
} from '@happier-dev/protocol/broker/plainBrokerSigningDirectoryV1';
import { BROKER_SIGNER_CHANGE_UNDELIVERED_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { plainBrokerSigningDirectoryAccountSelect, projectCurrentPlainBrokerSigningKeyFromAccount } from '@/app/encryption/plainBrokerSigningDirectory';
import { completeAccountScopedResealInTx } from '@/app/encryption/completeAccountScopedReseal';
import {
    ACCOUNT_RECOVERY_HISTORY_PATH_V1,
    ACCOUNT_RECOVERY_ROTATION_PATH_V1,
    AccountRecoveryHistoryReadRequestV1Schema,
    AccountRecoveryHistoryReadResponseV1Schema,
    accountRecoveryRotationErrorResponsesV1,
    AccountRecoveryRotationRequestV1Schema,
    AccountRecoveryRotationResponseV1Schema,
} from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { BrokerSignerChangeRefusedError, deliverBrokerSignerChange } from '@/app/encryption/brokerSignerChange';
import { applyAccountRecoveryRotation, AccountRecoveryRotationRevisionConflict, readAccountRecoveryHistoryForSignedCredentialInTx } from '@/app/encryption/applyAccountRecoveryRotation';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { InactiveAccountError } from "@/app/auth/accountStatus";
import { readDatabaseErrorCode } from '@/storage/transactionErrors';
import { z } from "zod/mini";
import { inTx } from "@/storage/inTx";
import { AccountEncryptionModeResponseSchema, AccountEncryptionCurrentnessResponseSchema, AccountEncryptionCurrentnessErrorResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountPqEnrollmentConflictResponseSchema, AccountPqEnrollmentMutationRequestV1Schema,
    AccountPqEnrollmentMutationResponseV1Schema } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { type Fastify } from "../../types";
import { sendJsonWithHttpEntityTag } from "@/app/api/utils/httpEntityTag";
import {
    admitAccountPqEnrollmentInTx,
    admitPlainBrokerSigningNominationInTx,
    deriveAccountEncryptionCurrentnessFromRow,
    isAccountContentKeyBindingRecoveryRequired,
    readAccountResourceRecipientAdmissionsInTx,
} from "@/app/encryption/accountContentKeyAdmission";
import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { accountEncryptionCurrentnessSelect, projectAccountEncryptionCurrentnessFromRow, publishAccountEncryptionCurrentnessAfterTx } from '@/app/encryption/accountEncryptionCurrentness';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import {
    isPresentUserAuthTokenKind,
    isVerifiedPresentPersonRequest,
    PRESENT_USER_REQUIRED_ERROR,
    PresentUserRequiredResponseSchema,
    requireFullAppPresentUserSignIn,
    requireNonMachinePresentUserSignIn,
    requireOwnSignIn,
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
                        select: { ...accountEncryptionCurrentnessSelect, encryptionOffStatement: true, brokerSignerChange: true },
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
                if (user.brokerSignerChange !== null && isVerifiedPresentPersonRequest(request)) {
                    const { log } = request;
                    reply.raw.once('finish', () => {
                        void deliverBrokerSignerChange(actorAccountId, new AbortController().signal).then(result => {
                            if (result?.delivery.status === 'refused') {
                                log.warn({ code: result.delivery.reason }, 'Broker signer change refused');
                            }
                        }).catch((error: unknown) => {
                            log.warn({ code: readDatabaseErrorCode(error) ?? 'broker_signer_change_delivery_failed' }, 'Could not deliver Broker signer change');
                        });
                    });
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
                const ownDevice = request.authTokenKind !== 'api_token';
                const current = ownDevice && user.brokerSignerChange !== null
                    ? { ...currentness, brokerSignerChangeUndelivered: true as const } : currentness;
                return sendJsonWithHttpEntityTag(request, reply, recipient?.status === 'available' ? {
                    ...current,
                    signedXWingRecipient: recipient.value.signedXWingRecipient,
                    recipientEd25519Pk: recipient.value.recipientEd25519Pk,
                } : currentness.mode === 'plain' && user.encryptionOffStatement && ownDevice
                    // Only the person's own devices hold the keys that open it.
                    ? { ...current, encryptionOffStatement: user.encryptionOffStatement }
                    : current);
            } catch (error) {
                if (error instanceof InactiveAccountError || readDatabaseErrorCode(error)) throw error;
                return reply.code(500).send({ error: "internal" });
            }
        },
    );

    app.put(
        ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
        {
            preHandler: [app.authenticate, requireOwnSignIn],
            schema: {
                body: z.strictObject({ encryptionOffStatement: AccountEncryptionOffCiphertextSchema }),
                response: {
                    204: z.undefined(),
                    403: PresentUserRequiredResponseSchema,
                    409: z.strictObject({ error: z.literal('account_not_plain') }),
                },
            },
        },
        async (request, reply) => {
            const kept = await inTx(async tx => {
                const where = { id: request.userId, status: 'active', encryptionMode: 'plain' } as const;
                const saved = await tx.account.updateMany({
                    where: { ...where, encryptionOffStatement: null },
                    data: { encryptionOffStatement: request.body.encryptionOffStatement },
                });
                if (saved.count === 1) {
                    await markAccountChanged(tx, { accountId: request.userId, kind: 'account', entityId: 'self' });
                    await publishAccountEncryptionCurrentnessAfterTx(tx, request.userId);
                    return true;
                }
                return (await tx.account.findFirst({ where, select: { id: true } })) !== null;
            });
            return kept ? reply.code(204).send() : reply.code(409).send({ error: 'account_not_plain' });
        },
    );

    app.get(
        ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1,
        {
            preHandler: [app.authenticate, requireFullAppPresentUserSignIn],
            schema: {
                response: {
                    200: PlainBrokerSigningCurrentV1Schema,
                    403: PresentUserRequiredResponseSchema,
                    409: z.strictObject({ error: z.literal('account_not_plain') }),
                },
            },
        },
        async (request, reply) => {
            const account = await inTx(tx => tx.account.findUnique({
                where: { id: request.userId }, select: plainBrokerSigningDirectoryAccountSelect,
            }), { readOnly: true, singleStatementRead: true });
            if (account?.status !== 'active' || account.encryptionMode !== 'plain') {
                return reply.code(409).send({ error: 'account_not_plain' });
            }
            const current = projectCurrentPlainBrokerSigningKeyFromAccount(account);
            return reply.header('Cache-Control', 'no-store').code(200).send({
                signingPublicKey: current ? encodeBase64(current, 'base64url') : null,
            });
        },
    );

    app.put(
        ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1,
        {
            preHandler: [app.authenticate, requireFullAppPresentUserSignIn],
            schema: {
                body: SignedPlainBrokerSigningNominationV1Schema,
                response: {
                    204: z.undefined(),
                    403: z.union([PresentUserRequiredResponseSchema, z.strictObject({ error: z.literal('invalid_proof') })]),
                    409: PlainBrokerSigningNominationConflictV1Schema,
                },
            },
        },
        async (request, reply) => {
            const result = await inTx(tx => admitPlainBrokerSigningNominationInTx(tx, request.userId, request.body));
            if (result === 'published') return reply.code(204).send();
            if (result === 'invalid_proof') return reply.code(403).send({ error: result });
            return reply.code(409).send({ error: result });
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
            const signal = createRequestAbortSignal(reply);
            // An earlier change goes first. One that still can't be delivered stays in front of this one.
            if (request.body.operation === 'commit') await deliverBrokerSignerChange(accountId, signal);
            const result = await applyAccountRecoveryRotation({
                accountId, tokenEpoch, signInId,
            }, request.body, env).catch(error => {
                if (error instanceof AccountRecoveryRotationRevisionConflict) return { status: 'credential_revision_conflict' as const };
                if (error instanceof BrokerSignerChangeRefusedError) {
                    return { status: error.reason === 'invalid' ? 'invalid_proof' as const : error.reason };
                }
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
                case BROKER_SIGNER_CHANGE_UNDELIVERED_V1:
                    return reply.code(409).send({ error: result.status });
                case 'challenge_unavailable':
                    return reply.code(503).send({ error: result.status });
                case 'rotated':
                    if (typeof app.disconnectAccountSockets === 'function') app.disconnectAccountSockets(request.userId);
                    return reply.send({ ...result, brokerSignerChange: (await deliverBrokerSignerChange(accountId, signal))?.delivery });
                default:
                    return reply.send(result);
            }
        },
    );

    app.post(
        "/v1/account/encryption/reseal/complete",
        {
            preHandler: [app.authenticate, requireOwnSignIn],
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

    app.patch(
        "/v1/account/encryption",
        {
            bodyLimit: 12 * 1024,
            // The same enrollment proof binds either credential to its own Account.
            config: { allowAccountDirectoryToken: "alongsideHome" },
            preHandler: [app.authenticate, async (request, reply) => {
                if (request.authTokenKind !== "account_directory") return requireOwnSignIn(request, reply);
            }],
            schema: {
                body: AccountPqEnrollmentMutationRequestV1Schema,
                response: {
                    200: AccountPqEnrollmentMutationResponseV1Schema,
                    409: z.union([AccountPqEnrollmentConflictResponseSchema, AccountRecipientKeyUnavailableResponseSchema]),
                    403: PresentUserRequiredResponseSchema,
                    500: z.object({ error: z.literal("internal") }),
                },
            },
        },
        async (request, reply) => {
            try {
                await getOrCreateServerIdentityId();
                const result = await inTx(tx => admitAccountPqEnrollmentInTx(tx, request.userId, request.body));
                if (result.status === "encryption_inconsistent") {
                    return reply.code(409).send({ error: "recipient_key_unavailable", reason: result.status });
                }
                return result.status === "conflict"
                    ? reply.code(409).send({ error: "account_pq_enrollment_conflict" })
                    : reply.send(result);
            } catch (error) {
                if (error instanceof InactiveAccountError || readDatabaseErrorCode(error)) throw error;
                return reply.code(500).send({ error: "internal" });
            }
        },
    );
}
