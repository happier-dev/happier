import { AccountScopedWritePolicyChangedResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { z } from "zod/mini";
import { QualifiedConnectedAccountQuotaNotFoundV4Schema, QualifiedProviderAccountUsageOwnershipErrorV4Schema, QualifiedProviderAccountUsageReadFailureV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { QualifiedProviderAccountUsageHistoryRequestV4Schema, QualifiedProviderAccountUsageHistoryResponseV4Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { ProviderAccountUsagePageProjectionReadV1Schema, ProviderAccountUsagePageProjectionWriteV1Schema, type StoredProviderAccountUsagePageProjectionV1Schema } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { ProviderAccountUsageDaySummaryReadV1Schema, ProviderAccountUsageDaySummaryWriteV1Schema,
    ProviderAccountUsageDaySummaryBatchReadV1Schema, type ProviderAccountUsageDaySummaryBatchFrameV1,
    ProviderAccountUsageDaySummaryResponseV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { projectProviderAccountUsageRecordV4 } from '../providerAccountUsage/recordStorage';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedConnectedAccountCredentialDeleteResponseV4Schema, QualifiedConnectedAccountConfigurationPatchV4Schema, QualifiedConnectedAccountCredentialErrorV4Schema, QualifiedConnectedAccountCredentialHealthPatchV4Schema, QualifiedConnectedAccountCredentialDeleteV4Schema, QualifiedConnectedAccountCredentialMutationSuccessV4Schema, QualifiedConnectedAccountCredentialWriteV4Schema, QualifiedConnectedAccountRefreshLeaseV4Schema, QualifiedConnectedAccountRefreshLeaseResponseV4Schema, QualifiedConnectedAccountQuotaQueryV4Schema, QualifiedConnectedAccountQuotaResponseV4Schema, QualifiedConnectedAccountSuccessV4Schema, QualifiedConnectedServiceUsageSourceResolutionV4Schema, QualifiedProviderAccountUsageWriteV4Schema, QualifiedProviderAccountUsageWriteSuccessV4Schema, QualifiedProviderAccountUsageRecordQueryV4Schema, QualifiedProviderAccountUsageReadErrorV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ManagedResourceDispositionV1Schema } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import { QualifiedConnectedAccountConfigurationSnapshotV4Schema, QualifiedConnectedAccountConfigurationTargetV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountListResponseV4Schema, QualifiedConnectedAccountGroupCreateV4Schema, QualifiedConnectedAccountGroupPatchV4Schema, QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema, QualifiedConnectedAccountGroupMemberAddV4Schema, QualifiedConnectedAccountGroupMemberMutationV4Schema, QualifiedConnectedAccountGroupMemberDeleteV4Schema, QualifiedConnectedAccountGroupActiveAccountV4Schema, QualifiedConnectedAccountGroupIncarnationV4Schema, QualifiedConnectedAccountGroupRefSchema, QualifiedConnectedAccountGroupListResponseV4Schema, QualifiedConnectedAccountGroupResponseV4Schema, QualifiedConnectedServiceUsageSourceV4Schema, QualifiedProviderAccountUsageRecordResponseV4Schema, QualifiedConnectedAccountServiceRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { QualifiedConnectedAccountRefSchema, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { parseQualifiedConnectedAccountV4NonnegativeIntegerQueryValue, parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { QualifiedConnectedAccountServiceListV4Schema, QualifiedConnectedAccountMultiServiceListResponseV4Schema, QualifiedConnectedAccountRefListV4Schema, QualifiedConnectedAccountSummaryListResponseV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { formatBrokerQuotaFreshnessHeader } from '@happier-dev/protocol/providers/brokerRouteGrantV1';

import type { Fastify } from "../../../types";
import { isLegacyHomeCredentialDeniedForRoute, PRESENT_USER_REQUIRED_ERROR } from '@/app/api/utils/apiTokenRouteAdmission';
import { sendJsonWithHttpEntityTag } from '@/app/api/utils/httpEntityTag';
import { isPresentUserAuthTokenKind, PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import { decodeSavedSecretResourceEnvelopes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { resolvePeerMediationGrantSigningConfig } from '@/app/machines/peer/mediation/mintDirectRouteGrantV1';
import { createTeamCredentialBrokerPresenceReader } from '@/app/teams/credentials/providerBrokerAdmission';
import { openTeamCredentialQuotaBroker } from '@/app/teams/credentials/quotaBrokerAdmission';
import {
    listQualifiedConnectedAccounts,
    acquireQualifiedConnectedServiceRefreshLease,
    deleteQualifiedConnectedServiceCredential,
    mutateQualifiedConnectedAccountConfiguration,
    mutateQualifiedConnectedServiceCredential,
    mutateQualifiedConnectedServiceCredentialHealth,
    readQualifiedConnectedAccountConfiguration,
    readQualifiedConnectedServiceCredential,
} from "./credentialRepository";
import {
    createQualifiedConnectedAccountGroup,
    createQualifiedConnectedAccountGroupMember,
    deleteQualifiedConnectedAccountGroup,
    deleteQualifiedConnectedAccountGroupMember,
    listQualifiedConnectedAccountGroups,
    patchQualifiedConnectedAccountGroup,
    patchQualifiedConnectedAccountGroupRuntimeState,
    readQualifiedConnectedAccountGroup,
    setQualifiedConnectedAccountGroupActiveAccount,
    updateQualifiedConnectedAccountGroupMember,
} from "./groupRepository";
import {
    deleteQualifiedProviderAccountUsageRecord,
    readExactQualifiedConnectedServiceUsageSource,
    readQualifiedProviderAccountUsageRecord,
    readQualifiedProviderAccountUsageHistory,
    writeQualifiedProviderAccountUsagePageProjection,
    readQualifiedProviderAccountUsageDaySummaries,
    writeQualifiedProviderAccountUsageDaySummary,
    readQualifiedConnectedAccountQuota,
    readQualifiedConnectedAccountQuotasBatch,
    readQualifiedProviderAccountUsageBatchQueries,
    requestQualifiedProviderAccountUsageRefresh,
    requestQualifiedConnectedAccountQuotaRefresh,
    QualifiedConnectedAccountUsageBasisError,
    unlinkQualifiedConnectedAccountQuota,
    writeQualifiedProviderAccountUsageRecord,
} from "./usageRepository";
import {
    ConnectedServiceUsageSourceBindingError,
    ConnectedServiceUsageSourceOwnershipError,
    ProviderAccountUsagePayloadInvariantError,
} from "../providerAccountUsage/types";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { projectGroupPolicyForFeature } from './groupPolicyProjection';
import { projectConnectedAccountCredentialDeleteResponse } from '../credentials/credentialDeleteResponse';
import { projectQualifiedProviderAccountUsageHistoryPage, streamQualifiedProviderAccountUsageHistory } from './usageHistoryStream';

const StructuredServiceQuerySchema = z.strictObject({
    service: z.union([z.string(), z.array(z.string())]),
});
const StructuredAccountListQuerySchema = z.union([
    StructuredServiceQuerySchema,
    z.strictObject({ services: z.union([z.string(), z.array(z.string())]) }),
    z.strictObject({ accounts: z.union([z.string(), z.array(z.string())]) }),
]);
const StructuredRefQuerySchema = z.strictObject({
    ref: z.union([z.string(), z.array(z.string())]),
});
const StructuredConfigurationTargetQuerySchema = z.strictObject({
    target: z.union([z.string(), z.array(z.string())]),
});
const StructuredGroupQuerySchema = z.strictObject({
    group: z.union([z.string(), z.array(z.string())]),
    expectedRuntimeStateRevision: z.optional(z.string()),
});
const StructuredGroupDeleteQuerySchema = z.strictObject({
    group: z.union([z.string(), z.array(z.string())]),
    expectedGeneration: z.string(),
    expectedRuntimeStateRevision: z.optional(z.string()),
    expectedIncarnation: z.optional(z.string()),
});
const StructuredGroupMemberDeleteQuerySchema = z.strictObject({
    mutation: z.union([z.string(), z.array(z.string())]),
});
const StructuredUsageSourceQuerySchema = z.strictObject({
    source: z.union([z.string(), z.array(z.string())]),
    expectedCredentialIncarnation: z.optional(z.string().check(z.trim(), z.minLength(1))),
});
const CredentialDeleteQuerySchema = z.strictObject({
    ref: z.union([z.string(), z.array(z.string())]),
    expectedCredentialRevision: z.string().check(z.trim(), z.minLength(1), z.maxLength(128)),
    cleanupGroupReferences: z.enum(["true", "false"]),
    emergencyRevoke: z.optional(z.enum(["true", "false"])),
    reviewOnly: z.optional(z.enum(["true", "false"])),
    managedResourceDispositions: z.optional(z.union([z.string(), z.array(z.string())])),
});
const ProviderUsageRecordQuerySchema =
    QualifiedProviderAccountUsageRecordQueryV4Schema;

const NotFoundResponseSchema = z.strictObject({
    error: z.enum([
        "connect_credential_not_found",
        "connect_quotas_not_found",
        "no_usage_observed",
        "connect_group_not_found",
        "provider_account_usage_source_not_found",
        "provider_account_usage_not_found",
    ]),
});
const GroupConflictResponseSchema = z.strictObject({
    error: z.enum([
        "connect_group_already_exists",
        "connect_group_generation_conflict",
        "connect_group_incarnation_conflict",
        "connect_group_runtime_state_revision_conflict",
        "connect_group_member_already_exists",
        "connect_group_member_not_found",
        "connect_group_member_account_required",
        "connect_group_active_profile_not_member",
        "connect_group_source_revision_conflict",
        "connect_group_profile_runtime_cooldown",
    ]),
    runtimeStateRevision: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
    generation: z.optional(z.number().check(z.int(), z.nonnegative())),
    resetAtMs: z.optional(z.number().check(z.int(), z.nonnegative())),
});

function parseOptionalQualifiedGroupIncarnation(
    value: string | undefined,
): string | undefined {
    return value === undefined
        ? undefined
        : QualifiedConnectedAccountGroupIncarnationV4Schema.parse(value);
}

async function readQualifiedQuotaReply(accountId: string, ref: QualifiedConnectedAccountRef) {
    const quota = await readQualifiedConnectedAccountQuota({ accountId, ref });
    return projectQualifiedQuotaReply(quota);
}

function projectQualifiedQuotaReply(quota: Awaited<ReturnType<typeof readQualifiedConnectedAccountQuota>>) {
    if (!quota) return { status: 404, body: { error: 'connect_quotas_not_found' } } as const;
    if (!('status' in quota)) return { status: 200, body: quota } as const;
    switch (quota.status) {
        case 'ownership_unproven':
            return { status: 409, body: { error: quota.status } } as const;
        case 'storage_mode_mismatch':
            return { status: 409, body: { error: 'provider_account_usage_storage_mode_mismatch' } } as const;
        case 'no_usage_observed':
            return { status: 404, body: { error: quota.status } } as const;
        case 'not_found':
            return { status: 404, body: { error: 'connect_quotas_not_found' } } as const;
    }
}

export function registerQualifiedConnectedAccountCredentialRoutesV4(
    app: Fastify,
): void {
    app.get("/v4/connect/qualified/accounts", {
        preHandler: app.authenticate,
        schema: {
            querystring: StructuredAccountListQuerySchema,
            response: {
                200: z.union([QualifiedConnectedAccountListResponseV4Schema, QualifiedConnectedAccountMultiServiceListResponseV4Schema, QualifiedConnectedAccountSummaryListResponseV4Schema]),
                400: z.strictObject({
                    error: z.literal("invalid-params"),
                }),
            },
        },
    }, async (request, reply) => {
        if ("accounts" in request.query) {
            let refs;
            try {
                refs = parseQualifiedConnectedAccountV4StructuredQueryValue(
                    QualifiedConnectedAccountRefListV4Schema,
                    request.query.accounts,
                );
            } catch {
                return reply.code(400).send({ error: "invalid-params" });
            }
            const accounts = await listQualifiedConnectedAccounts({
                accountId: request.userId,
                refs,
            });
            return reply.send({ accounts });
        }
        if ("services" in request.query) {
            let services;
            try {
                services = parseQualifiedConnectedAccountV4StructuredQueryValue(
                    QualifiedConnectedAccountServiceListV4Schema,
                    request.query.services,
                );
            } catch {
                return reply.code(400).send({ error: "invalid-params" });
            }
            const accounts = await listQualifiedConnectedAccounts({
                accountId: request.userId,
                services,
            });
            return reply.send({ services, accounts });
        }
        let service;
        try {
            service =
                parseQualifiedConnectedAccountV4StructuredQueryValue(
                    QualifiedConnectedAccountServiceRefSchema,
                    request.query.service,
                );
        } catch {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const accounts =
            await listQualifiedConnectedAccounts({
            accountId: request.userId,
            service,
        });
        return reply.send({ service, accounts });
    });

    app.post("/v4/connect/qualified/credential", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedConnectedAccountCredentialWriteV4Schema,
            response: {
                200:
                    QualifiedConnectedAccountCredentialMutationSuccessV4Schema,
                400: z.strictObject({
                    error: z.literal("invalid-params"),
                }),
                403: PresentUserRequiredResponseSchema,
                409: z.union([QualifiedConnectedAccountCredentialErrorV4Schema, AccountScopedWritePolicyChangedResponseSchema]),
                503: z.strictObject({ error: z.literal('broker_operation_unavailable') }),
            },
        },
    }, async (request, reply) => {
        const { savedSecretResourceUpdates: heldUpdates, ...write } = { savedSecretResourceUpdates: undefined, ...request.body };
        // Held keys change under the same person-only admission as the Saved Secret update route.
        if (heldUpdates && !isPresentUserAuthTokenKind(request.authTokenKind)) {
            return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
        }
        const savedSecretResourceUpdates = heldUpdates?.map(update => {
            const keyEnvelopes = decodeSavedSecretResourceEnvelopes(update.keyEnvelopes);
            return keyEnvelopes ? { ...update, keyEnvelopes } : null;
        });
        if (savedSecretResourceUpdates?.some(update => update === null)) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const result =
            await mutateQualifiedConnectedServiceCredential({
            accountId: request.userId,
            ...write,
            ...(savedSecretResourceUpdates ? { savedSecretResourceUpdates: savedSecretResourceUpdates.filter(update => update !== null) } : {}),
        });
        if (result.status === 'broker_operation_unavailable') {
            return reply.code(503).send({ error: result.status });
        }
        if (result.status === 'account_scoped_write_policy_changed') {
            return reply.code(409).send({ error: result.status, currentness: result.currentness });
        }
        if (result.status === "storage_mode_mismatch") {
            return reply.code(400).send({ error: "invalid-params" });
        }
        if (result.status === "revision_required") {
            return reply.code(400).send({ error: "invalid-params" });
        }
        if (result.status === "provider_identity_mismatch") {
            return reply.code(409).send({
                error: "connect_reconnect_provider_identity_mismatch",
            });
        }
        if (result.status === "authentication_mode_mismatch") {
            return reply.code(409).send({
                error: "connect_authentication_mode_mismatch",
            });
        }
        if (result.status === "saved_secret_held") {
            return reply.code(409).send({ error: "connect_credential_saved_secret_held" });
        }
        if (result.status === "saved_secret_reference_invalid") {
            return reply.code(409).send({ error: "connect_credential_saved_secret_reference_invalid" });
        }
        if (result.status === "superseded") {
            return reply.code(409).send({
                error: "connect_credential_mutation_superseded",
                reason: result.reason,
                credentialRevision: result.credentialRevision,
                configurationRevision: result.configurationRevision,
            });
        }
        return reply.send({
            success: true,
            credentialRevision: result.credentialRevision,
            configurationRevision: result.configurationRevision,
        });
    });

    app.get("/v4/connect/qualified/credential", {
        preHandler: app.authenticate,
        schema: {
            querystring: StructuredRefQuerySchema,
            response: {
                200: QualifiedConnectedAccountCredentialSnapshotV4Schema,
                400: z.strictObject({
                    error: z.literal("invalid-params"),
                }),
                404: z.strictObject({
                    error: z.literal("connect_credential_not_found"),
                }),
                409: QualifiedConnectedAccountCredentialErrorV4Schema,
            },
        },
    }, async (request, reply) => {
        let ref;
        try {
            ref = parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountRefSchema,
                request.query.ref,
            );
        } catch {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const result =
            await readQualifiedConnectedServiceCredential({
                accountId: request.userId,
                ref,
            });
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_credential_not_found",
            });
        }
        if (result.status === "storage_mode_mismatch") {
            return reply.code(400).send({ error: "invalid-params" });
        }
        if (result.status === "unsupported_format") {
            return reply.code(409).send({
                error: "connect_credential_unsupported_format",
            });
        }
        return reply.send({ ref, ...result.credential });
    });

    app.get("/v4/connect/qualified/configuration", {
        preHandler: app.authenticate,
        schema: {
            querystring: StructuredConfigurationTargetQuerySchema,
            response: {
                200:
                    QualifiedConnectedAccountConfigurationSnapshotV4Schema,
                400: z.strictObject({
                    error: z.literal("invalid-params"),
                }),
                404: z.strictObject({
                    error: z.literal("connect_credential_not_found"),
                }),
            },
        },
    }, async (request, reply) => {
        let target;
        try {
            target = parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountConfigurationTargetV4Schema,
                request.query.target,
            );
        } catch {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const configuration =
            await readQualifiedConnectedAccountConfiguration({
                accountId: request.userId,
                target,
            });
        if (!configuration) {
            return reply.code(404).send({
                error: "connect_credential_not_found",
            });
        }
        if ("status" in configuration) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        return reply.send(configuration);
    });

    app.patch("/v4/connect/qualified/configuration", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedConnectedAccountConfigurationPatchV4Schema,
            response: {
                200:
                    QualifiedConnectedAccountCredentialMutationSuccessV4Schema,
                400: z.strictObject({
                    error: z.literal("invalid-params"),
                }),
                404: z.strictObject({
                    error: z.literal("connect_credential_not_found"),
                }),
                409: QualifiedConnectedAccountCredentialErrorV4Schema,
                503: z.strictObject({ error: z.literal('broker_operation_unavailable') }),
            },
        },
    }, async (request, reply) => {
        const result =
            await mutateQualifiedConnectedAccountConfiguration({
                accountId: request.userId,
                target: request.body.target,
                expectedCredentialRevision:
                    request.body.expectedCredentialRevision,
                expectedConfigurationRevision:
                    request.body.expectedConfigurationRevision,
                replacementContentEnvelope:
                    request.body.replacementContentEnvelope,
                ...(request.body.scopeChange ? { scopeChange: request.body.scopeChange } : {}),
            });
        if (result.status === 'broker_operation_unavailable') {
            return reply.code(503).send({ error: result.status });
        }
        if (
            result.status === "storage_mode_mismatch"
            || result.status === "revision_required"
        ) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_credential_not_found",
            });
        }
        if (result.status === "superseded") {
            return reply.code(409).send({
                error: "connect_credential_mutation_superseded",
                reason: result.reason,
                credentialRevision: result.credentialRevision,
                configurationRevision: result.configurationRevision,
            });
        }
        return reply.send({
            success: true,
            credentialRevision: result.credentialRevision,
            configurationRevision: result.configurationRevision,
        });
    });

    app.patch("/v4/connect/qualified/credential/health", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedConnectedAccountCredentialHealthPatchV4Schema,
            response: {
                200:
                    QualifiedConnectedAccountCredentialMutationSuccessV4Schema,
                400: z.strictObject({
                    error: z.literal("invalid-params"),
                }),
                404: z.strictObject({
                    error: z.literal("connect_credential_not_found"),
                }),
                409: QualifiedConnectedAccountCredentialErrorV4Schema,
            },
        },
    }, async (request, reply) => {
        const result =
            await mutateQualifiedConnectedServiceCredentialHealth({ accountId: request.userId, ...request.body });
        if (
            result.status === "storage_mode_mismatch"
            || result.status === "revision_required"
        ) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_credential_not_found",
            });
        }
        if (result.status === "unsupported_format") {
            return reply.code(409).send({
                error: "connect_credential_unsupported_format",
            });
        }
        if (result.status === "superseded") {
            return reply.code(409).send({
                error: "connect_credential_mutation_superseded",
                reason: result.reason,
                credentialRevision: result.credentialRevision,
                configurationRevision: result.configurationRevision,
            });
        }
        return reply.send({
            success: true,
            credentialRevision: result.credentialRevision,
            configurationRevision: result.configurationRevision,
        });
    });

    app.delete("/v4/connect/qualified/credential", {
        preHandler: app.authenticate,
        schema: {
            querystring: CredentialDeleteQuerySchema,
            response: {
                200: QualifiedConnectedAccountCredentialDeleteResponseV4Schema,
                400: z.strictObject({ error: z.literal("invalid-params") }),
                404: NotFoundResponseSchema,
                409: QualifiedConnectedAccountCredentialErrorV4Schema,
            },
        },
    }, async (request, reply) => {
        let ref;
        let managedResourceDispositions;
        try {
            ref = parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountRefSchema,
                request.query.ref,
            );
            if (request.query.managedResourceDispositions !== undefined) managedResourceDispositions = parseQualifiedConnectedAccountV4StructuredQueryValue(z.array(ManagedResourceDispositionV1Schema), request.query.managedResourceDispositions);
        } catch {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const result = await deleteQualifiedConnectedServiceCredential({
            accountId: request.userId,
            ref,
            expectedCredentialRevision:
                request.query.expectedCredentialRevision,
            cleanupGroupReferences:
                request.query.cleanupGroupReferences === "true",
            emergencyRevoke: request.query.emergencyRevoke === "true",
            reviewOnly: request.query.reviewOnly === "true",
            managedResourceDispositions,
        });
        if (
            result.status === "storage_mode_mismatch"
            || result.status === "revision_required"
        ) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_credential_not_found",
            });
        }
        if (result.status === "referenced") {
            return reply.code(409).send({
                error: "connect_credential_referenced_by_group",
            });
        }
        if (result.status === "ready") return reply.send({ status: "ready" });
        if (result.status === "superseded") {
            return reply.code(409).send({
                error: "connect_credential_mutation_superseded",
                reason: "credential_revision_mismatch",
                credentialRevision: result.credentialRevision,
                configurationRevision: result.configurationRevision,
            });
        }
        const response = projectConnectedAccountCredentialDeleteResponse(result);
        return response.statusCode === 200 ? reply.code(200).send(response.body) : reply.code(409).send(response.body);
    });

    app.post("/v4/connect/qualified/credential/refresh-lease", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedConnectedAccountRefreshLeaseV4Schema,
            response: {
                200:
                    QualifiedConnectedAccountRefreshLeaseResponseV4Schema,
                400: z.strictObject({ error: z.literal("invalid-params") }),
                404: NotFoundResponseSchema,
            },
        },
    }, async (request, reply) => {
        const result =
            await acquireQualifiedConnectedServiceRefreshLease({
                accountId: request.userId,
                ref: request.body.ref,
                ownerId: request.body.ownerId,
                ttlMs: request.body.ttlMs,
                expectedCredentialRevision:
                    request.body.expectedCredentialRevision,
            });
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_credential_not_found",
            });
        }
        if (result.status === "revision_required") {
            return reply.code(400).send({ error: "invalid-params" });
        }
        return reply.send({
            acquired: result.acquired,
            leaseUntil: result.leaseUntil,
            ownerId: result.ownerId,
            credentialRevision: result.credentialRevision,
        });
    });

    app.get("/v4/connect/qualified/quotas", {
        preHandler: app.authenticate,
        schema: {
            querystring: StructuredRefQuerySchema,
            response: {
                200: QualifiedConnectedAccountQuotaResponseV4Schema,
                400: z.strictObject({ error: z.literal("invalid-params") }),
                404: QualifiedConnectedAccountQuotaNotFoundV4Schema,
                409: QualifiedProviderAccountUsageReadFailureV4Schema,
            },
        },
    }, async (request, reply) => {
        let ref;
        try {
            ref = parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountRefSchema,
                request.query.ref,
            );
        } catch {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const { status, body } = await readQualifiedQuotaReply(request.userId, ref);
        return reply.code(status).send(body);
    });

    app.delete("/v4/connect/qualified/quotas", {
        preHandler: app.authenticate,
        schema: {
            querystring: StructuredRefQuerySchema,
            response: {
                200: QualifiedConnectedAccountSuccessV4Schema,
                400: z.strictObject({ error: z.literal("invalid-params") }),
                404: NotFoundResponseSchema,
                409: QualifiedProviderAccountUsageReadErrorV4Schema,
            },
        },
    }, async (request, reply) => {
        let ref;
        try {
            ref = parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountRefSchema,
                request.query.ref,
            );
        } catch {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const result = await unlinkQualifiedConnectedAccountQuota({
            accountId: request.userId,
            ref,
        });
        if (result === "storage_mode_mismatch") {
            return reply.code(409).send({
                error: "provider_account_usage_storage_mode_mismatch",
            });
        }
        if (result === "not_found") {
            return reply.code(404).send({
                error: "connect_quotas_not_found",
            });
        }
        return reply.send({ success: true });
    });

    app.post("/v4/connect/qualified/quotas/refresh", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedConnectedAccountQuotaQueryV4Schema,
            response: {
                200: QualifiedConnectedAccountSuccessV4Schema,
                404: NotFoundResponseSchema,
                409: QualifiedProviderAccountUsageReadFailureV4Schema,
            },
        },
    }, async (request, reply) => {
        const result =
            await requestQualifiedConnectedAccountQuotaRefresh({
                accountId: request.userId,
                ref: request.body.ref,
            });
        if (result === "ownership_unproven") {
            return reply.code(409).send({ error: result });
        }
        if (result === "storage_mode_mismatch") {
            return reply.code(409).send({
                error: "provider_account_usage_storage_mode_mismatch",
            });
        }
        if (result === "no_usage_observed") {
            return reply.code(404).send({ error: result });
        }
        if (result === "not_found") {
            return reply.code(404).send({
                error: "connect_quotas_not_found",
            });
        }
        return reply.send({ success: true });
    });

    app.get("/v4/connect/qualified/groups", {
        preHandler: app.authenticate,
        schema: {
            querystring: StructuredServiceQuerySchema,
            response: {
                200: QualifiedConnectedAccountGroupListResponseV4Schema,
                400: z.strictObject({ error: z.literal("invalid-params") }),
            },
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        let service;
        try {
            service = parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountServiceRefSchema,
                request.query.service,
            );
        } catch {
            return reply.code(400).send({ error: "invalid-params" });
        }
        return reply.send({
            groups: (await listQualifiedConnectedAccountGroups({
                accountId: request.userId,
                service,
            })).map(projectGroupPolicyForFeature(requestHomeEnv)),
        });
    });

    app.post("/v4/connect/qualified/groups", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedConnectedAccountGroupCreateV4Schema,
            response: {
                200: QualifiedConnectedAccountGroupResponseV4Schema,
                400: z.strictObject({ error: z.literal("invalid-params") }),
                409: GroupConflictResponseSchema,
            },
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        if (request.body.group.policy?.autoUseQuotaResetsWhenExhausted === true
            && !isServerFeatureEnabledForRequest("connectedServices.autoQuotaReset", requestHomeEnv)) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        if (request.body.group.policy?.autoDisablePlanInvalidAccounts === true
            && !isServerFeatureEnabledForRequest("connectedServices.autoDisablePlanInvalid", requestHomeEnv)) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        if (request.body.group.policy?.quotaLimitSelection !== undefined
            && !isServerFeatureEnabledForRequest("connectedServices.poolQuotaLimitSelection", requestHomeEnv)) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const result = await createQualifiedConnectedAccountGroup({
            accountId: request.userId,
            ...request.body,
        });
        if (result.status === "already_exists") {
            return reply.code(409).send({
                error: "connect_group_already_exists",
            });
        }
        if (result.status === "source_superseded") {
            return reply.code(409).send({
                error: "connect_group_source_revision_conflict",
            });
        }
        if (result.status !== "written") {
            return reply.code(409).send({
                error: "connect_group_runtime_state_revision_conflict",
                runtimeStateRevision:
                    result.status === "superseded"
                        ? result.runtimeStateRevision
                        : null,
            });
        }
        return reply.send({ group: projectGroupPolicyForFeature(requestHomeEnv)(result.group) });
    });

    app.get("/v4/connect/qualified/group", {
        preHandler: app.authenticate,
        schema: {
            querystring: StructuredGroupQuerySchema,
            response: {
                200: QualifiedConnectedAccountGroupResponseV4Schema,
                400: z.strictObject({ error: z.literal("invalid-params") }),
                404: NotFoundResponseSchema,
                409: GroupConflictResponseSchema,
            },
        },
    }, async (request, reply) => {
        let group;
        let expectedRuntimeStateRevision;
        try {
            group = parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountGroupRefSchema,
                request.query.group,
            );
            expectedRuntimeStateRevision = parseQualifiedConnectedAccountV4NonnegativeIntegerQueryValue(
                request.query.expectedRuntimeStateRevision,
            );
        } catch {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const stored = await readQualifiedConnectedAccountGroup({
            accountId: request.userId,
            service: group.service,
            groupId: group.groupId,
        });
        if (!stored) {
            return reply.code(404).send({
                error: "connect_group_not_found",
            });
        }
        if (
            expectedRuntimeStateRevision !== undefined
            && expectedRuntimeStateRevision
                !== stored.runtimeStateRevision
        ) {
            return reply.code(409).send({
                error: "connect_group_runtime_state_revision_conflict",
                runtimeStateRevision: stored.runtimeStateRevision,
            });
        }
        return reply.send({ group: projectGroupPolicyForFeature(await readRequestHomeEnv(request))(stored) });
    });

    app.patch("/v4/connect/qualified/group", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedConnectedAccountGroupPatchV4Schema,
            response: {
                200: QualifiedConnectedAccountGroupResponseV4Schema,
                400: z.strictObject({ error: z.literal("invalid-params") }),
                404: NotFoundResponseSchema,
                409: GroupConflictResponseSchema,
            },
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        if (request.body.policy?.autoUseQuotaResetsWhenExhausted === true
            && !isServerFeatureEnabledForRequest("connectedServices.autoQuotaReset", requestHomeEnv)) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        if (request.body.policy?.autoDisablePlanInvalidAccounts === true
            && !isServerFeatureEnabledForRequest("connectedServices.autoDisablePlanInvalid", requestHomeEnv)) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        if (request.body.policy?.quotaLimitSelection !== undefined
            && !isServerFeatureEnabledForRequest("connectedServices.poolQuotaLimitSelection", requestHomeEnv)) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const result = await patchQualifiedConnectedAccountGroup({
            accountId: request.userId,
            patch: request.body,
            expectedIncarnation:
                request.body.expectedIncarnation ?? null,
        });
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_group_not_found",
            });
        }
        if (result.status === "incarnation_superseded") {
            return reply.code(409).send({
                error: "connect_group_incarnation_conflict",
            });
        }
        if (result.status === "generation_superseded") {
            return reply.code(409).send({
                error: "connect_group_generation_conflict",
                generation: result.generation,
            });
        }
        if (result.status === "member_not_found"
            || result.status === "member_disabled") {
            return reply.code(409).send({
                error: "connect_group_active_profile_not_member",
            });
        }
        if (result.status === "source_superseded") {
            return reply.code(409).send({
                error: "connect_group_source_revision_conflict",
            });
        }
        if (result.status !== "written") {
            return reply.code(409).send({
                error: "connect_group_runtime_state_revision_conflict",
                runtimeStateRevision:
                    result.status === "superseded"
                        ? result.runtimeStateRevision
                        : null,
            });
        }
        return reply.send({ group: projectGroupPolicyForFeature(requestHomeEnv)(result.group) });
    });

    app.delete("/v4/connect/qualified/group", {
        preHandler: app.authenticate,
        schema: {
            querystring: StructuredGroupDeleteQuerySchema,
            response: {
                200: QualifiedConnectedAccountSuccessV4Schema,
                400: z.strictObject({ error: z.literal("invalid-params") }),
                404: NotFoundResponseSchema,
                409: GroupConflictResponseSchema,
            },
        },
    }, async (request, reply) => {
        let group;
        let expectedRuntimeStateRevision;
        let expectedGeneration;
        let expectedIncarnation;
        try {
            group = parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountGroupRefSchema,
                request.query.group,
            );
            expectedRuntimeStateRevision = parseQualifiedConnectedAccountV4NonnegativeIntegerQueryValue(
                request.query.expectedRuntimeStateRevision,
            );
            expectedGeneration = parseQualifiedConnectedAccountV4NonnegativeIntegerQueryValue(
                request.query.expectedGeneration,
            );
            if (expectedGeneration === undefined) {
                throw new Error("Expected group generation");
            }
            expectedIncarnation = parseOptionalQualifiedGroupIncarnation(
                request.query.expectedIncarnation,
            );
        } catch {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const result = await deleteQualifiedConnectedAccountGroup({
            accountId: request.userId,
            service: group.service,
            groupId: group.groupId,
            expectedGeneration,
            ...(expectedRuntimeStateRevision !== undefined
                ? { expectedRuntimeStateRevision }
                : {}),
            expectedIncarnation: expectedIncarnation ?? null,
        });
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_group_not_found",
            });
        }
        if (result.status === "superseded") {
            return reply.code(409).send({
                error: "connect_group_runtime_state_revision_conflict",
                runtimeStateRevision: result.runtimeStateRevision,
            });
        }
        if (result.status === "incarnation_superseded") {
            return reply.code(409).send({
                error: "connect_group_incarnation_conflict",
            });
        }
        if (result.status === "generation_superseded") {
            return reply.code(409).send({
                error: "connect_group_generation_conflict",
                generation: result.generation,
            });
        }
        return reply.send({ success: true });
    });

    app.patch("/v4/connect/qualified/group/runtime-state", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema,
            response: {
                200: QualifiedConnectedAccountGroupResponseV4Schema,
                404: NotFoundResponseSchema,
                409: GroupConflictResponseSchema,
            },
        },
    }, async (request, reply) => {
        const result =
            await patchQualifiedConnectedAccountGroupRuntimeState({
                accountId: request.userId,
                patch: request.body,
                expectedIncarnation:
                    request.body.expectedIncarnation ?? null,
            });
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_group_not_found",
            });
        }
        if (result.status === "member_not_found") {
            return reply.code(409).send({
                error: "connect_group_member_not_found",
            });
        }
        if (result.status === "incarnation_superseded") {
            return reply.code(409).send({
                error: "connect_group_incarnation_conflict",
            });
        }
        if (result.status === "generation_superseded") {
            return reply.code(409).send({
                error: "connect_group_generation_conflict",
                generation: result.generation,
            });
        }
        if (result.status !== "written") {
            return reply.code(409).send({
                error: "connect_group_runtime_state_revision_conflict",
                runtimeStateRevision:
                    result.status === "superseded"
                        ? result.runtimeStateRevision
                        : null,
            });
        }
        return reply.send({ group: projectGroupPolicyForFeature(await readRequestHomeEnv(request))(result.group) });
    });

    app.post("/v4/connect/qualified/group/members", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedConnectedAccountGroupMemberAddV4Schema,
            response: {
                200: QualifiedConnectedAccountGroupResponseV4Schema,
                404: NotFoundResponseSchema,
                409: GroupConflictResponseSchema,
            },
        },
    }, async (request, reply) => {
        const result =
            await createQualifiedConnectedAccountGroupMember({
                accountId: request.userId,
                mutation: request.body,
                expectedIncarnation:
                    request.body.expectedIncarnation ?? null,
            });
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_group_not_found",
            });
        }
        if (result.status === "already_exists") {
            return reply.code(409).send({
                error: "connect_group_member_already_exists",
            });
        }
        if (result.status === "member_account_required") {
            return reply.code(409).send({
                error: "connect_group_member_account_required",
            });
        }
        if (result.status === "member_not_found") {
            return reply.code(409).send({
                error: "connect_group_member_not_found",
            });
        }
        if (result.status === "incarnation_superseded") {
            return reply.code(409).send({
                error: "connect_group_incarnation_conflict",
            });
        }
        if (result.status === "generation_superseded") {
            return reply.code(409).send({
                error: "connect_group_generation_conflict",
                generation: result.generation,
            });
        }
        if (result.status === "source_superseded") {
            return reply.code(409).send({
                error: "connect_group_source_revision_conflict",
            });
        }
        if (result.status !== "written") {
            return reply.code(409).send({
                error: "connect_group_runtime_state_revision_conflict",
                runtimeStateRevision:
                    result.status === "superseded"
                        ? result.runtimeStateRevision
                        : null,
            });
        }
        return reply.send({ group: projectGroupPolicyForFeature(await readRequestHomeEnv(request))(result.group) });
    });

    app.patch("/v4/connect/qualified/group/member", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedConnectedAccountGroupMemberMutationV4Schema,
            response: {
                200: QualifiedConnectedAccountGroupResponseV4Schema,
                404: NotFoundResponseSchema,
                409: GroupConflictResponseSchema,
            },
        },
    }, async (request, reply) => {
        const result =
            await updateQualifiedConnectedAccountGroupMember({
                accountId: request.userId,
                mutation: request.body,
                expectedIncarnation:
                    request.body.expectedIncarnation ?? null,
            });
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_group_not_found",
            });
        }
        if (result.status === "member_not_found") {
            return reply.code(409).send({
                error: "connect_group_member_not_found",
            });
        }
        if (result.status === "incarnation_superseded") {
            return reply.code(409).send({
                error: "connect_group_incarnation_conflict",
            });
        }
        if (result.status === "generation_superseded") {
            return reply.code(409).send({
                error: "connect_group_generation_conflict",
                generation: result.generation,
            });
        }
        if (result.status !== "written") {
            return reply.code(409).send({
                error: "connect_group_runtime_state_revision_conflict",
                runtimeStateRevision:
                    result.status === "superseded"
                        ? result.runtimeStateRevision
                        : null,
            });
        }
        return reply.send({ group: projectGroupPolicyForFeature(await readRequestHomeEnv(request))(result.group) });
    });

    app.delete("/v4/connect/qualified/group/member", {
        preHandler: app.authenticate,
        schema: {
            querystring: StructuredGroupMemberDeleteQuerySchema,
            response: {
                200: QualifiedConnectedAccountGroupResponseV4Schema,
                400: z.strictObject({ error: z.literal("invalid-params") }),
                404: NotFoundResponseSchema,
                409: GroupConflictResponseSchema,
            },
        },
    }, async (request, reply) => {
        let mutation;
        try {
            mutation = parseQualifiedConnectedAccountV4StructuredQueryValue(
                QualifiedConnectedAccountGroupMemberDeleteV4Schema,
                request.query.mutation,
            );
        } catch {
            return reply.code(400).send({ error: "invalid-params" });
        }
        const result =
            await deleteQualifiedConnectedAccountGroupMember({
                accountId: request.userId,
                mutation,
                expectedIncarnation:
                    mutation.expectedIncarnation ?? null,
            });
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_group_not_found",
            });
        }
        if (result.status === "member_not_found") {
            return reply.code(409).send({
                error: "connect_group_member_not_found",
            });
        }
        if (result.status === "incarnation_superseded") {
            return reply.code(409).send({
                error: "connect_group_incarnation_conflict",
            });
        }
        if (result.status === "generation_superseded") {
            return reply.code(409).send({
                error: "connect_group_generation_conflict",
                generation: result.generation,
            });
        }
        if (result.status !== "written") {
            return reply.code(409).send({
                error: "connect_group_runtime_state_revision_conflict",
                runtimeStateRevision:
                    result.status === "superseded"
                        ? result.runtimeStateRevision
                        : null,
            });
        }
        return reply.send({ group: projectGroupPolicyForFeature(await readRequestHomeEnv(request))(result.group) });
    });

    app.post("/v4/connect/qualified/group/active-account", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedConnectedAccountGroupActiveAccountV4Schema,
            response: {
                200: QualifiedConnectedAccountGroupResponseV4Schema,
                404: NotFoundResponseSchema,
                409: GroupConflictResponseSchema,
            },
        },
    }, async (request, reply) => {
        const result =
            await setQualifiedConnectedAccountGroupActiveAccount({
                accountId: request.userId,
                mutation: request.body,
                expectedIncarnation:
                    request.body.expectedIncarnation ?? null,
            });
        if (result.status === "not_found") {
            return reply.code(404).send({
                error: "connect_group_not_found",
            });
        }
        if (
            result.status === "member_not_found"
            || result.status === "member_disabled"
        ) {
            return reply.code(409).send({
                error: "connect_group_active_profile_not_member",
            });
        }
        if (result.status === "incarnation_superseded") {
            return reply.code(409).send({
                error: "connect_group_incarnation_conflict",
            });
        }
        if (result.status === "generation_superseded") {
            return reply.code(409).send({
                error: "connect_group_generation_conflict",
                generation: result.generation,
            });
        }
        if (result.status === "source_superseded") {
            return reply.code(409).send({
                error: "connect_group_source_revision_conflict",
            });
        }
        if (result.status === "runtime_cooldown") {
            return reply.code(409).send({
                error: "connect_group_profile_runtime_cooldown",
                ...(result.resetAtMs !== undefined
                    ? { resetAtMs: result.resetAtMs }
                    : {}),
            });
        }
        if (result.status !== "written") {
            return reply.code(409).send({
                error: "connect_group_runtime_state_revision_conflict",
                runtimeStateRevision:
                    result.status === "superseded"
                        ? result.runtimeStateRevision
                        : null,
            });
        }
        return reply.send({ group: projectGroupPolicyForFeature(await readRequestHomeEnv(request))(result.group) });
    });

    app.get(
        "/v4/connect/qualified/provider-account-usage/sources/resolve",
        {
            preHandler: app.authenticate,
            schema: {
                querystring: StructuredUsageSourceQuerySchema,
                response: {
                    200:
                        QualifiedConnectedServiceUsageSourceResolutionV4Schema,
                    400: z.strictObject({
                        error: z.literal("invalid-params"),
                    }),
                    404: NotFoundResponseSchema,
                    409: QualifiedProviderAccountUsageOwnershipErrorV4Schema,
                },
            },
        },
        async (request, reply) => {
            let source;
            try {
                source =
                    parseQualifiedConnectedAccountV4StructuredQueryValue(
                        QualifiedConnectedServiceUsageSourceV4Schema,
                        request.query.source,
                    );
            } catch {
                return reply.code(400).send({
                    error: "invalid-params",
                });
            }
            const resolved =
                await readExactQualifiedConnectedServiceUsageSource({
                    accountId: request.userId,
                    source,
                    expectedCredentialIncarnation: request.query.expectedCredentialIncarnation,
                });
            if (!resolved) {
                return reply.code(404).send({
                    error:
                        "provider_account_usage_source_not_found",
                });
            }
            if ('status' in resolved) {
                return reply.code(409).send({ error: resolved.status });
            }
            return reply.send(resolved);
        },
    );


    app.post("/v4/connect/qualified/provider-account-usage", {
        preHandler: app.authenticate,
        schema: {
            body: QualifiedProviderAccountUsageWriteV4Schema,
            response: {
                200: QualifiedProviderAccountUsageWriteSuccessV4Schema,
                400: z.strictObject({ error: z.literal("invalid-params") }),
                409: QualifiedConnectedAccountCredentialErrorV4Schema,
            },
        },
    }, async (request, reply) => {
        const {
            source,
            expectedCredentialRevision,
            expectedConfigurationRevision,
            metadata,
            refreshRequestedAt,
            ...write
        } = request.body;
        if (
            write.status === "refresh_requested"
            || write.fetchedAt === undefined
            || write.staleAfterMs === undefined
        ) {
            return reply.code(400).send({ error: "invalid-params" });
        }
        try {
            const result =
                await writeQualifiedProviderAccountUsageRecord({
                    accountId: request.userId,
                    source,
                    expectedCredentialRevision,
                    expectedConfigurationRevision,
                    recordId: write.recordId,
                    recordKey: write.recordKey,
                    payloadMode: write.payloadMode,
                    status: write.status,
                    fetchedAt: write.fetchedAt,
                    staleAfterMs: write.staleAfterMs,
                    addressedRefreshRequestedAt: refreshRequestedAt,
                    ...(write.snapshot
                        ? { snapshot: write.snapshot }
                        : {}),
                    ...(write.sealedPayload
                        ? { sealedPayload: write.sealedPayload }
                        : {}),
                    ...(metadata?.materialFingerprint
                        ? {
                            materialFingerprint:
                                metadata.materialFingerprint,
                        }
                        : {}),
                });
            return reply.send({
                success: true,
                source: result.sourceOutcome,
            });
        } catch (error) {
            if (
                error instanceof
                    QualifiedConnectedAccountUsageBasisError
            ) {
                return reply.code(409).send({
                    error: "connect_credential_mutation_superseded",
                    reason: error.reason,
                    credentialRevision: error.credentialRevision,
                    configurationRevision:
                        error.configurationRevision,
                });
            }
            if (
                error instanceof
                    ConnectedServiceUsageSourceBindingError
                || error instanceof
                    ConnectedServiceUsageSourceOwnershipError
                || error instanceof
                    ProviderAccountUsagePayloadInvariantError
            ) {
                return reply.code(400).send({
                    error: "invalid-params",
                });
            }
            throw error;
        }
    });

    app.get('/v4/connect/qualified/provider-account-usage/day-summaries', {
        preHandler: app.authenticate,
        schema: { querystring: z.strictObject({ query: z.union([z.string(), z.array(z.string())]) }), response: {
            200: ProviderAccountUsageDaySummaryResponseV1Schema, 400: z.strictObject({ error: z.literal('invalid-params') }),
            404: NotFoundResponseSchema, 409: QualifiedProviderAccountUsageReadErrorV4Schema,
        } },
    }, async (request, reply) => {
        let query;
        try { query = parseQualifiedConnectedAccountV4StructuredQueryValue(ProviderAccountUsageDaySummaryReadV1Schema, request.query.query); }
        catch { return reply.code(400).send({ error: 'invalid-params' }); }
        const result = await readQualifiedProviderAccountUsageDaySummaries({ accountId: request.userId, ...query });
        if (result.status === 'not_found') return reply.code(404).send({ error: 'provider_account_usage_not_found' });
        if (result.status === 'storage_mode_mismatch') return reply.code(409).send({ error: 'provider_account_usage_storage_mode_mismatch' });
        reply.header('cache-control', 'no-store');
        return reply.send({ summaries: result.summaries, missingDays: result.missingDays });
    });

    const projectCurrentUsage = (result: Awaited<ReturnType<typeof readQualifiedProviderAccountUsageRecord>>) => {
        if (result.status !== 'resolved') return result;
        const { record, sources } = result;
        if (record.payloadMode === 'plain_json_v1' ? !record.snapshot : !record.sealedPayload) {
            return { status: 'not_found' as const };
        }
        return { status: 'resolved' as const, body: projectProviderAccountUsageRecordV4(record, sources) };
    };

    app.post(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, {
        preHandler: app.authenticate,
        schema: { body: ProviderAccountUsageDaySummaryBatchReadV1Schema },
    }, async (request, reply) => {
        const accountId = request.userId;
        const stream = new Readable({ read() {} });
        const prepareTeamQuota = async () => {
            const env = await readRequestHomeEnv(request);
            if (!isServerFeatureEnabledForRequest('teams.credentialResources', env)) return { reasonCode: 'feature_disabled' } as const;
            if (isLegacyHomeCredentialDeniedForRoute(request, false)) return { reasonCode: PRESENT_USER_REQUIRED_ERROR } as const;
            const signing = resolvePeerMediationGrantSigningConfig(env);
            const cancel = new AbortController();
            const abort = () => cancel.abort();
            request.raw.once('aborted', abort);
            reply.raw.once('close', abort);
            if (request.raw.aborted || reply.raw.destroyed) abort();
            stream.once('close', () => {
                request.raw.off('aborted', abort);
                reply.raw.off('close', abort);
            });
            return {
                readCurrentPresence: createTeamCredentialBrokerPresenceReader(app.machineDaemonPresence),
                nowMs: Date.now(), env, signal: cancel.signal,
                ...(signing.ok ? { signingKey: { keyId: signing.keyId, secretKey: signing.secretKey } } : {}),
            };
        };
        let teamQuota: ReturnType<typeof prepareTeamQuota> | undefined;
        const send = (frame: ProviderAccountUsageDaySummaryBatchFrameV1) => {
            if (!stream.destroyed) stream.push(JSON.stringify(frame) + '\n');
        };
        const quotaQueries = request.body.queries.flatMap((query, index) => 'quota' in query ? [{ index, ref: query.quota.ref }] : []);
        const quotaOffsets = new Map(quotaQueries.map(({ index }, offset) => [index, offset]));
        let quotas: ReturnType<typeof readQualifiedConnectedAccountQuotasBatch> | undefined;
        const dayQueries = request.body.queries.flatMap((query, index) =>
            'source' in query || 'recordId' in query ? [{ index, query }] : []);
        const dayOffsets = new Map(dayQueries.map(({ index }, offset) => [index, offset]));
        let daySummaries: ReturnType<typeof readQualifiedProviderAccountUsageBatchQueries> | undefined;
        void Promise.all(request.body.queries.map(async (query, index) => {
            try {
                if ('quota' in query) {
                    quotas ??= readQualifiedConnectedAccountQuotasBatch({ accountId, refs: quotaQueries.map(item => item.ref) });
                    const quota = (await quotas)[quotaOffsets.get(index)!]!;
                    if (quota.status === 'rejected') throw quota.reason;
                    send({ index, kind: 'quota', value: projectQualifiedQuotaReply(quota.value) });
                    return;
                }
                if ('teamQuota' in query || 'teamQuotaForSession' in query) {
                    const context = await (teamQuota ??= prepareTeamQuota());
                    const kind = 'teamQuotaForSession' in query ? 'team_quota_for_session' : 'team_quota';
                    if (context.reasonCode) {
                        send({ index, kind, value: { ok: false, reasonCode: context.reasonCode } });
                        return;
                    }
                    const broker = { ...context, actorAccountId: accountId, grantId: randomUUID() };
                    if ('teamQuotaForSession' in query) {
                        const { freshness, selection, ...value } = await openTeamCredentialQuotaBroker({
                            ...broker, query: query.teamQuotaForSession,
                        });
                        send({ index, kind: 'team_quota_for_session', value,
                            ...(selection ? { selection } : {}), ...(freshness ? { freshness: formatBrokerQuotaFreshnessHeader(freshness) } : {}) });
                    } else {
                        const { freshness, ...value } = await openTeamCredentialQuotaBroker({
                            ...broker, request: query.teamQuota,
                        });
                        send({ index, kind: 'team_quota', value, ...(freshness ? { freshness: formatBrokerQuotaFreshnessHeader(freshness) } : {}) });
                    }
                    return;
                }
                daySummaries ??= readQualifiedProviderAccountUsageBatchQueries({ accountId, queries: dayQueries.map(item => item.query) });
                const resultAtIndex = (await daySummaries)[dayOffsets.get(index)!]!;
                if (resultAtIndex.status === 'rejected') throw resultAtIndex.reason;
                const batch = resultAtIndex.value;
                if ('source' in query) {
                    const source = batch.source;
                    send({ index, kind: 'source', value: source ? ('status' in source ? { error: source.status } : source) : null });
                    if (!source || 'status' in source || stream.destroyed) return;
                    if (query.includeCurrent && batch.current) send({ index, kind: 'record', value: projectCurrentUsage(batch.current) });
                }
                if (!query.includeCoverage) return;
                const result = batch.summary!;
                if ('maintenance' in query && query.maintenance) {
                    send({ index, kind: 'summary', value: result.status === 'resolved' ? {
                        status: 'resolved', summaries: [], missingDays: [],
                        maintenance: { summaries: result.summaries, missingDays: result.missingDays },
                    } : { status: result.status } });
                    return;
                }
                send({ index, kind: 'summary', value: result.status === 'resolved' ? {
                    status: result.status,
                    summaries: result.summaries.map(({ dayStartAtMs, payload: { content, coverage } }) => ({ dayStartAtMs, content, coverage })),
                    missingDays: result.missingDays.map(({ dayStartAtMs, coverage }) => ({ dayStartAtMs, coverage })),
                } : { status: result.status } });
                if (!query.projection || stream.destroyed) return;
                if (result.status !== 'resolved') {
                    send({ index, kind: 'projection', value: { status: result.status } });
                    return;
                }
                // Coverage precedes projection so a newer day proof cannot
                // be attached to a projection read earlier.
                const history = batch.projection!;
                if (history.status !== 'resolved') {
                    send({ index, kind: 'projection', value: { status: history.status } });
                } else if ('projection' in history) {
                    send({ index, kind: 'projection', value: { status: 'resolved',
                        body: { projection: history.projection, complete: history.complete },
                        etag: history.projection ? providerAccountUsageProjectionEtag(history.projection, history.complete) : null } });
                }
            } catch {
                request.log.error({ index }, 'Qualified Usage batch read failed');
                send({ index, kind: 'read_failed' });
            }
        })).then(() => { if (!stream.destroyed) stream.push(null); });
        reply.header('cache-control', 'no-store');
        return reply.type('application/x-ndjson').send(stream);
    });

    app.put('/v4/connect/qualified/provider-account-usage/day-summaries', {
        preHandler: app.authenticate,
        schema: { body: ProviderAccountUsageDaySummaryWriteV1Schema, response: {
            200: z.strictObject({ success: z.literal(true) }), 404: NotFoundResponseSchema,
            409: z.union([QualifiedProviderAccountUsageReadErrorV4Schema,
                z.strictObject({ error: z.literal('provider_account_usage_day_summary_conflict') })]),
        } },
    }, async (request, reply) => {
        const result = await writeQualifiedProviderAccountUsageDaySummary({ accountId: request.userId, ...request.body });
        if (result === 'not_found') return reply.code(404).send({ error: 'provider_account_usage_not_found' });
        if (result === 'storage_mode_mismatch') return reply.code(409).send({ error: 'provider_account_usage_storage_mode_mismatch' });
        if (result === 'summary_conflict') return reply.code(409).send({ error: 'provider_account_usage_day_summary_conflict' });
        reply.header('cache-control', 'no-store');
        return reply.send({ success: true });
    });

    app.route<{
        Querystring: { query: string | string[] };
        Reply: z.infer<typeof QualifiedProviderAccountUsageHistoryResponseV4Schema>
            | z.infer<typeof ProviderAccountUsagePageProjectionReadV1Schema>
            | z.infer<typeof QualifiedProviderAccountUsageReadErrorV4Schema>
            | z.infer<typeof NotFoundResponseSchema> | { error: 'invalid-params' } | Readable | undefined;
    }>({ method: 'GET', url: '/v4/connect/qualified/provider-account-usage/history', exposeHeadRoute: false,
        preHandler: app.authenticate,
        schema: { querystring: z.strictObject({ query: z.union([z.string(), z.array(z.string())]) }), response: { 200: z.optional(z.union([QualifiedProviderAccountUsageHistoryResponseV4Schema, ProviderAccountUsagePageProjectionReadV1Schema])), 304: z.optional(z.null()), 400: z.strictObject({ error: z.literal('invalid-params') }), 404: NotFoundResponseSchema, 409: QualifiedProviderAccountUsageReadErrorV4Schema } },
        handler: async (request, reply) => {
            let query;
            try { query = parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedProviderAccountUsageHistoryRequestV4Schema, request.query.query); }
            catch { return reply.code(400).send({ error: 'invalid-params' }); }
            const page = await readQualifiedProviderAccountUsageHistory({ accountId: request.userId, ...query });
            if (page.status === 'storage_mode_mismatch') return reply.code(409).send({ error: 'provider_account_usage_storage_mode_mismatch' });
            if (page.status === 'not_found') return reply.code(404).send({ error: 'provider_account_usage_not_found' });
            if ('projection' in page) {
                reply.header('x-happier-usage-projection-complete', String(page.complete));
                // Coverage is part of this representation: an accepted tail
                // changes its validator even when the protected prefix does not.
                const etag = page.projection ? providerAccountUsageProjectionEtag(page.projection, page.complete) : null;
                const exposed = reply.getHeader('access-control-expose-headers');
                reply.header('access-control-expose-headers', [...(Array.isArray(exposed) ? exposed : exposed ? [String(exposed)] : []),
                    'x-happier-usage-projection-complete', 'x-happier-usage-projection-prefix', 'ETag'].join(', '));
                const vary = reply.getHeader('vary');
                reply.header('vary', [...(Array.isArray(vary) ? vary : vary ? [String(vary)] : []), 'Authorization'].join(', '));
                reply.header('cache-control', 'private, no-cache');
                if (page.prefix) reply.header('x-happier-usage-projection-prefix', encodeURIComponent(JSON.stringify(page.prefix)));
                const body = { projection: page.projection, complete: page.complete };
                if (etag) {
                    // Qualified source, Account mode and accepted prefix were
                    // admitted above; a validator can never bypass those checks.
                    return sendJsonWithHttpEntityTag(request, reply, body, etag);
                }
                return reply.send(body);
            }
            if ('history' in query && request.headers.accept?.includes('application/x-ndjson')) {
                return reply.type('application/x-ndjson').send(Readable.from(streamQualifiedProviderAccountUsageHistory({
                    accountId: request.userId, recordId: query.recordId, history: query.history, firstPage: page,
                    isCancelled: () => reply.raw.destroyed,
                })));
            }
            return reply.send(projectQualifiedProviderAccountUsageHistoryPage(page));
        }
    });

    app.put('/v4/connect/qualified/provider-account-usage/history', {
        preHandler: app.authenticate,
        schema: { body: ProviderAccountUsagePageProjectionWriteV1Schema, response: {
            200: z.strictObject({ success: z.literal(true) }), 404: NotFoundResponseSchema,
            409: z.union([QualifiedProviderAccountUsageReadErrorV4Schema, z.strictObject({ error: z.literal('provider_account_usage_projection_conflict') })]),
        } },
    }, async (request, reply) => {
        const result = await writeQualifiedProviderAccountUsagePageProjection({ accountId: request.userId, ...request.body });
        if (result === 'not_found') return reply.code(404).send({ error: 'provider_account_usage_not_found' });
        if (result === 'storage_mode_mismatch') return reply.code(409).send({ error: 'provider_account_usage_storage_mode_mismatch' });
        if (result === 'projection_conflict') return reply.code(409).send({ error: 'provider_account_usage_projection_conflict' });
        if (result.projection) reply.header('etag', providerAccountUsageProjectionEtag(result.projection));
        const exposed = reply.getHeader('access-control-expose-headers');
        reply.header('access-control-expose-headers', [...(Array.isArray(exposed) ? exposed : exposed ? [String(exposed)] : []), 'ETag'].join(', '));
        reply.header('cache-control', 'no-store');
        return reply.send({ success: true });
    });

    app.get(
        "/v4/connect/qualified/provider-account-usage/record",
        {
            preHandler: app.authenticate,
            schema: {
                querystring: ProviderUsageRecordQuerySchema,
                response: {
                    200:
                        QualifiedProviderAccountUsageRecordResponseV4Schema,
                    404: NotFoundResponseSchema,
                    409: QualifiedProviderAccountUsageReadErrorV4Schema,
                },
            },
        },
        async (request, reply) => {
            const result = projectCurrentUsage(await readQualifiedProviderAccountUsageRecord({
                accountId: request.userId, recordId: request.query.recordId,
            }));
            if (result.status === "storage_mode_mismatch") {
                return reply.code(409).send({
                    error:
                        "provider_account_usage_storage_mode_mismatch",
                });
            }
            if (result.status === "not_found") {
                return reply.code(404).send({
                    error: "provider_account_usage_not_found",
                });
            }
            return reply.send(result.body);
        },
    );

    app.delete(
        "/v4/connect/qualified/provider-account-usage/record",
        {
            preHandler: app.authenticate,
            schema: {
                querystring: ProviderUsageRecordQuerySchema,
                response: {
                    200: QualifiedConnectedAccountSuccessV4Schema,
                    404: NotFoundResponseSchema,
                    409: QualifiedProviderAccountUsageReadErrorV4Schema,
                },
            },
        },
        async (request, reply) => {
            const result =
                await deleteQualifiedProviderAccountUsageRecord({
                accountId: request.userId,
                recordId: request.query.recordId,
            });
            if (result === "storage_mode_mismatch") {
                return reply.code(409).send({
                    error: "provider_account_usage_storage_mode_mismatch",
                });
            }
            if (result === "not_found") {
                return reply.code(404).send({
                    error: "provider_account_usage_not_found",
                });
            }
            return reply.send({ success: true });
        },
    );

    app.post(
        "/v4/connect/qualified/provider-account-usage/record/refresh",
        {
            preHandler: app.authenticate,
            schema: {
                body: QualifiedProviderAccountUsageRecordQueryV4Schema,
                response: {
                    200: QualifiedConnectedAccountSuccessV4Schema,
                    404: NotFoundResponseSchema,
                    409: QualifiedProviderAccountUsageReadErrorV4Schema,
                },
            },
        },
        async (request, reply) => {
            const result =
                await requestQualifiedProviderAccountUsageRefresh({
                accountId: request.userId,
                recordId: request.body.recordId,
            });
            if (result === "storage_mode_mismatch") {
                return reply.code(409).send({
                    error: "provider_account_usage_storage_mode_mismatch",
                });
            }
            if (result === "not_found") {
                return reply.code(404).send({
                    error: "provider_account_usage_not_found",
                });
            }
            return reply.send({ success: true });
        },
    );
}

function providerAccountUsageProjectionEtag(
    projection: z.infer<typeof StoredProviderAccountUsagePageProjectionV1Schema>,
    complete = false,
): string {
    const hash = createHash('sha256');
    const content = projection.content;
    if (content.t === 'encrypted' && /^[A-Za-z0-9+/_=:.-]+$/u.test(content.c)) {
        // Keep the validator byte-for-byte compatible. The admitted envelope's
        // only c field is a JSON string whose encoded contents need no escaping.
        const envelope = JSON.stringify({ projection: { ...projection, content: { ...content, c: '' } }, complete });
        const ciphertextOffset = envelope.indexOf('"c":""') + '"c":"'.length;
        hash.update(envelope.slice(0, ciphertextOffset)).update(content.c).update(envelope.slice(ciphertextOffset));
    } else {
        hash.update(JSON.stringify({ projection, complete }));
    }
    return '"' + hash.digest('hex') + '"';
}
