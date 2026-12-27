import { z } from "zod/mini";
import { log } from "@/utils/logging/log";
import { inTx } from "@/storage/inTx";
import { type Fastify } from "../../types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { ACCOUNT_SETTINGS_V2_UPDATE_REQUEST_MAX_UTF8_BYTES, AccountSettingsV2GetResponseSchema, AccountSettingsV2UpdateRequestAdmissionSchema, AccountSettingsV2UpdateRequestSchema, AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { AccountScopedWritePolicyChangedResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountStoredContentUpgradeRequiredV1Schema } from '@happier-dev/protocol/clientCompatibility/upgradeRequiredV1';
import {
    enforceProfilePreservingSettingsWriterCompatibilityForHttpRequest,
} from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { AccountSettingsPublicationConflict, writeAccountSettingsInTx } from "@/app/accountSettings/writeAccountSettingsInTx";
import {
    deriveAccountEncryptionCurrentnessFromRow,
} from "@/app/encryption/accountContentKeyAdmission";
import { openPlainAccountSettingsDbValue } from "@/app/encryption/accountSettingsStorage";
import {
    AccountSettingsStorageUnavailableResponseSchema,
    resolveAccountSettingsStorageUnavailableRouteError,
} from "./accountSettingsStorageUnavailableRouteError";
import { readDatabaseErrorCode } from "@/storage/transactionErrors";
import {
    PresentUserRequiredResponseSchema,
    requirePresentUser,
} from "@/app/api/utils/requirePresentUser";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_HEADER, ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_VALUE, ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_STATUS_HTTP_HEADER } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { resolveAccountRemoteAlertPolicyCurrentness } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { recordAssembledResponse } from "@/app/api/utils/enableSchemaValidation";
import { makeHttpEntityTag, sendJsonWithHttpEntityTag } from "@/app/api/utils/httpEntityTag";

const AccountSettingsV1Get200Schema = z.object({
    settings: z.nullable(z.string()),
    settingsVersion: z.number(),
});

const AccountSettingsV1Update200Schema = z.union([
    z.object({
        success: z.literal(true),
        version: z.number(),
    }),
    z.object({
        success: z.literal(false),
        error: z.literal('version-mismatch'),
        currentVersion: z.number(),
        currentSettings: z.nullable(z.string()),
    }),
]);

export function registerAccountSettingsRoutes(app: Fastify): void {
    // Get Account Settings API
    app.get('/v1/account/settings', {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.settings"),
        },
        schema: {
            response: {
                200: AccountSettingsV1Get200Schema,
                304: z.optional(z.null()),
                400: z.object({ error: z.literal("plain_account_requires_settings_v2") }),
                503: AccountSettingsStorageUnavailableResponseSchema,
                500: z.object({
                    error: z.literal('Failed to get account settings')
                })
            }
        }
    }, async (request, reply) => {
        try {
            const user = await inTx(tx => tx.account.findUnique({
                where: { id: request.userId },
                select: {
                    settings: true,
                    settingsVersion: true,
                    remoteAlertPolicy: true,
                    publicKey: true,
                    encryptionMode: true,
                    contentPublicKey: true,
                    contentPublicKeySig: true,
                }
            }), { readOnly: true, singleStatementRead: true });

            if (!user) {
                return reply.code(500).send({ error: 'Failed to get account settings' });
            }

            const currentness =
                deriveAccountEncryptionCurrentnessFromRow(user);
            if (currentness.status === "inconsistent") {
                return reply.code(503).send({
                    error: "account_settings_storage_unavailable",
                });
            }
            const mode = currentness.currentness.encryptionMode;
            if (mode === "plain") {
                return reply.code(400).send({ error: "plain_account_requires_settings_v2" });
            }

            const remoteAlertPolicyStatus =
                resolveAccountRemoteAlertPolicyCurrentness(user.remoteAlertPolicy, user.settingsVersion).status;
            reply.header(ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_STATUS_HTTP_HEADER, remoteAlertPolicyStatus);
            const etag = makeHttpEntityTag(`v1:${mode}:${user.settingsVersion}:${remoteAlertPolicyStatus}:${user.settings ?? ""}`);
            return sendJsonWithHttpEntityTag(
                request,
                reply,
                recordAssembledResponse(AccountSettingsV1Get200Schema, {
                    settings: user.settings,
                    settingsVersion: user.settingsVersion,
                }),
                etag,
            );
        } catch (error) {
            if (readDatabaseErrorCode(error)) throw error;
            return reply.code(500).send({ error: 'Failed to get account settings' });
        }
    });

    // Update Account Settings API
    app.post('/v1/account/settings', {
        // The predecessor writer stores the same Account Settings document as
        // V2 does, so it inherits the canonical envelope ceiling instead of the
        // application-wide body limit. The V2 request form is the larger of the
        // two encodings for one ciphertext, so reusing it admits every
        // canonical V1 write and nothing beyond the stored document bound.
        // Reads stay permissive for values a predecessor already stored.
        bodyLimit: ACCOUNT_SETTINGS_V2_UPDATE_REQUEST_MAX_UTF8_BYTES,
        schema: {
            body: z.object({
                settings: z.nullable(z.string()),
                expectedVersion: z.number().check(z.int(), z.minimum(0))
            }),
            response: {
                200: AccountSettingsV1Update200Schema,
                400: z.object({ error: z.literal("plain_account_requires_settings_v2") }),
                403: PresentUserRequiredResponseSchema,
                401: z.object({ error: z.literal("invalid_token") }),
                409: AccountScopedWritePolicyChangedResponseSchema,
                426: AccountStoredContentUpgradeRequiredV1Schema,
                503: AccountSettingsStorageUnavailableResponseSchema,
                500: z.object({
                    success: z.literal(false),
                    error: z.literal('Failed to update account settings')
                })
            }
        },
        preHandler: [app.authenticate, requirePresentUser]
    }, async (request, reply) => {
        if (!await enforceProfilePreservingSettingsWriterCompatibilityForHttpRequest(
            request,
            reply,
        )) return;

        const userId = request.userId;
        const { settings, expectedVersion } = request.body;

        try {
            const result = await inTx((tx) => writeAccountSettingsInTx({
                tx,
                accountId: userId,
                authenticatedTokenEpoch: request.authTokenEpoch,
                expectedVersion,
                next: { kind: "v1", settings },
            })).catch((error: unknown) => {
                if (error instanceof AccountSettingsPublicationConflict) return error.result;
                throw error;
            });

            if ('remoteAlertPolicyStatus' in result) reply.header(ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_STATUS_HTTP_HEADER, result.remoteAlertPolicyStatus);

            if (result.status === "authentication_stale") return reply.code(401).send({ error: "invalid_token" });
            if (result.status === "account_not_found") {
                return reply.code(500).send({
                    success: false,
                    error: 'Failed to update account settings'
                });
            }

            if (result.status === 'account_scoped_write_policy_changed') {
                return reply.code(409).send({ error: result.status, currentness: result.currentness });
            }
            if (result.status === "plain_requires_v2") {
                return reply.code(400).send({ error: "plain_account_requires_settings_v2" });
            }
            if (result.status === "storage_unavailable") {
                return reply.code(503).send({
                    error: "account_settings_storage_unavailable",
                });
            }

            if (result.status === "version_mismatch") {
                return reply.code(200).send(recordAssembledResponse(AccountSettingsV1Update200Schema, {
                    success: false,
                    error: 'version-mismatch',
                    currentVersion: result.currentVersion,
                    currentSettings: result.currentSettings,
                }));
            }

            if (result.status !== "success") {
                return reply.code(500).send({
                    success: false,
                    error: "Failed to update account settings",
                });
            }

            return reply.send(recordAssembledResponse(AccountSettingsV1Update200Schema, {
                success: true,
                version: result.version,
            }));
        } catch (error) {
            if (readDatabaseErrorCode(error)) throw error;
            log({ module: 'api', level: 'error' }, `Failed to update account settings: ${error}`);
            return reply.code(500).send({
                success: false,
                error: 'Failed to update account settings'
            });
        }
    });

    // V2 envelope-aware settings API for plaintext accounts and keyless flows.
    app.get("/v2/account/settings", {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.settings"),
        },
        schema: {
            response: {
                200: AccountSettingsV2GetResponseSchema,
                304: z.optional(z.null()),
                503: AccountSettingsStorageUnavailableResponseSchema,
                500: z.object({ error: z.literal("internal") }),
            },
        },
    }, async (request, reply) => {
        try {
            const user = await inTx(tx => tx.account.findUnique({
                where: { id: request.userId },
                select: {
                    settings: true,
                    settingsVersion: true,
                    remoteAlertPolicy: true,
                    publicKey: true,
                    encryptionMode: true,
                    contentPublicKey: true,
                    contentPublicKeySig: true,
                },
            }), { readOnly: true, singleStatementRead: true });
            if (!user) return reply.code(500).send({ error: "internal" });

            const currentness =
                deriveAccountEncryptionCurrentnessFromRow(user);
            if (currentness.status === "inconsistent") {
                return reply.code(503).send({
                    error: "account_settings_storage_unavailable",
                });
            }
            const mode = currentness.currentness.encryptionMode;
            const openedPlain = mode === "e2ee"
                ? null
                : openPlainAccountSettingsDbValue({ accountId: request.userId, dbValue: user.settings });
            const remoteAlertPolicyStatus =
                resolveAccountRemoteAlertPolicyCurrentness(user.remoteAlertPolicy, user.settingsVersion).status;
            reply.header(ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_HEADER, ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_VALUE);
            reply.header(ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_STATUS_HTTP_HEADER, remoteAlertPolicyStatus);
            const etag = makeHttpEntityTag(`v2:${mode}:${user.settingsVersion}:${remoteAlertPolicyStatus}:${user.settings ?? ""}`);
            return sendJsonWithHttpEntityTag(
                request,
                reply,
                recordAssembledResponse(AccountSettingsV2GetResponseSchema, mode === "e2ee"
                    ? {
                        content: user.settings ? { t: "encrypted" as const, c: user.settings } : null,
                        version: user.settingsVersion,
                    }
                    : {
                        content: openedPlain,
                        version: user.settingsVersion,
                    }),
                etag,
            );
        } catch (error) {
            if (readDatabaseErrorCode(error)) throw error;
            const storageUnavailable = resolveAccountSettingsStorageUnavailableRouteError(error);
            if (storageUnavailable) {
                return reply.code(storageUnavailable.statusCode).send(storageUnavailable.body);
            }
            return reply.code(500).send({ error: "internal" });
        }
    });

    app.post("/v2/account/settings", {
        bodyLimit: ACCOUNT_SETTINGS_V2_UPDATE_REQUEST_MAX_UTF8_BYTES,
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            body: AccountSettingsV2UpdateRequestAdmissionSchema,
            response: {
                200: AccountSettingsV2UpdateResponseSchema,
                400: z.object({ error: z.literal("invalid-params") }),
                403: PresentUserRequiredResponseSchema,
                401: z.object({ error: z.literal("invalid_token") }),
                409: AccountScopedWritePolicyChangedResponseSchema,
                426: AccountStoredContentUpgradeRequiredV1Schema,
                503: AccountSettingsStorageUnavailableResponseSchema,
                500: z.object({ error: z.literal("internal") }),
            },
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        if (!await enforceProfilePreservingSettingsWriterCompatibilityForHttpRequest(
            request,
            reply,
        )) return;

        const userId = request.userId;
        const parsedRequest = AccountSettingsV2UpdateRequestSchema.safeParse(request.body);
        if (!parsedRequest.success) {
            return reply.send(recordAssembledResponse(AccountSettingsV2UpdateResponseSchema, { success: false, error: "invalid", reason: "tooLarge" }));
        }
        const { content, expectedVersion, remoteAlertPolicy, expectedProfileTransferRevision } = parsedRequest.data;
        // Keep the Account document write available while Follow is off, but do
        // not refresh its server-readable remote-alert projection. Existing
        // rows remain compatibility-readable and become stale as the document
        // version advances; the delivery owner is independently feature-gated.
        const admittedRemoteAlertPolicy = isServerFeatureEnabledForRequest("sessions.following", requestHomeEnv)
            ? remoteAlertPolicy
            : undefined;

        try {
            const result = await inTx((tx) => writeAccountSettingsInTx({
                tx,
                accountId: userId,
                authenticatedTokenEpoch: request.authTokenEpoch,
                expectedVersion,
                homeEnv: requestHomeEnv,
                ...(expectedProfileTransferRevision === undefined ? {} : { expectedProfileTransferRevision }),
                next: {
                    kind: "v2",
                    content,
                    ...(admittedRemoteAlertPolicy === undefined ? {} : { remoteAlertPolicy: admittedRemoteAlertPolicy }),
                },
            })).catch((error: unknown) => {
                if (error instanceof AccountSettingsPublicationConflict) return error.result;
                throw error;
            });

            if ('remoteAlertPolicyStatus' in result) reply.header(ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_STATUS_HTTP_HEADER, result.remoteAlertPolicyStatus);

            if (result.status === "authentication_stale") return reply.code(401).send({ error: "invalid_token" });
            if (result.status === "account_not_found") return reply.code(500).send({ error: "internal" });
            if (result.status === "storage_unavailable") {
                return reply.code(503).send({
                    error: "account_settings_storage_unavailable",
                });
            }
            if (result.status === 'account_scoped_write_policy_changed') {
                return reply.code(409).send({ error: result.status, currentness: result.currentness });
            }
            if (result.status === "invalid_content") return reply.code(400).send({ error: "invalid-params" });
            if (result.status === 'profile_transfer_mismatch') return reply.send(recordAssembledResponse(AccountSettingsV2UpdateResponseSchema, {
                success: false,
                error: 'profile-transfer-mismatch',
                currentProfileTransferRevision: result.currentRevision,
            }));
            if (result.status === "version_mismatch") {
                return reply.send(recordAssembledResponse(AccountSettingsV2UpdateResponseSchema, {
                    success: false,
                    error: "version-mismatch",
                    currentVersion: result.currentVersion,
                    currentContent: result.currentContent ?? null,
                }));
            }
            if (result.status !== "success") return reply.code(500).send({ error: "internal" });
            return reply.send(recordAssembledResponse(AccountSettingsV2UpdateResponseSchema, { success: true, version: result.version }));
        } catch (error) {
            if (readDatabaseErrorCode(error)) throw error;
            const storageUnavailable = resolveAccountSettingsStorageUnavailableRouteError(error);
            if (storageUnavailable) {
                return reply.code(storageUnavailable.statusCode).send(storageUnavailable.body);
            }
            log({ module: "api", level: "error" }, `Failed to update v2 account settings: ${error}`);
            return reply.code(500).send({ error: "internal" });
        }
    });
}
