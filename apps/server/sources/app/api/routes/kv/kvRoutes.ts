import { AccountScopedWritePolicyChangedResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountScopedWritePolicyChangedError } from '@/app/encryption/accountScopedWritePolicy';
import { AccountStoredContentUpgradeRequiredV1Schema } from '@happier-dev/protocol/clientCompatibility/upgradeRequiredV1';
import * as privacyKit from "privacy-kit";
import { z } from "zod/mini";
import { isTransactionStorageError } from '@/storage/transactionErrors';
import { sendTransactionUnavailable } from '@/app/api/utils/sendTransactionUnavailable';
import { Fastify } from "../../types";
import { kvGet } from "@/app/kv/kvGet";
import { kvList } from "@/app/kv/kvList";
import { ACCOUNT_KV_BULK_READ_MAX, kvBulkGet } from "@/app/kv/kvBulkGet";
import { kvMutate, KvMutationRequestSchema } from "@/app/kv/kvMutate";
import {
    enforceCurrentAccountStoredContentCompatibilityForHttpRequest,
    readAccountStoredContentCompatibilityForHttpRequest,
} from "@/app/clientCompatibility/accountStoredContentCompatibility";
import {
    classifyAccountJsonKvStoredContent,
    isAccountJsonKvKey,
    AccountJsonKvStoredContentModeMismatchError,
    AccountJsonKvStoredContentUpgradeRequiredError,
} from "@/app/kv/accountJsonKvStoredContent";
import { assertAccountJsonKvReadStoredContentMatchesAccount } from "@/app/kv/accountJsonKvStoredContentRead";
import { AccountScopedKvReservedKeyError } from "@/app/kv/accountScopedKv";
import { log } from "@/utils/logging/log";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { recordAssembledResponse } from "@/app/api/utils/enableSchemaValidation";
import { makeHttpEntityTag, matchesHttpIfNoneMatch } from "@/app/api/utils/httpEntityTag";

const KvEntry200Schema = z.object({
    key: z.string(),
    value: z.string(),
    version: z.number(),
});
const KvGet200Schema = z.nullable(KvEntry200Schema);
const KvList200Schema = z.object({
    items: z.array(KvEntry200Schema),
});
const KvBulk200Schema = z.object({
    values: z.array(KvEntry200Schema),
});
const KvMutate200Schema = z.object({
    success: z.literal(true),
    results: z.array(z.object({
        key: z.string(),
        version: z.number(),
    })),
});

function containsCurrentAccountJsonKvStoredContent(
    items: ReadonlyArray<Readonly<{ key: string; value: string }>>,
): boolean {
    return items.some((item) => {
        if (!isAccountJsonKvKey(item.key)) {
            return false;
        }
        const classification = classifyAccountJsonKvStoredContent({
            key: item.key,
            value: privacyKit.decodeBase64(item.value),
        });
        return classification.domain !== "generic"
            && classification.representation.startsWith("current_");
    });
}

export function kvRoutes(app: Fastify) {
    // GET /v1/kv/:key - Get single value
    app.get('/v1/kv/:key', {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                key: z.string()
            }),
            response: {
                200: KvGet200Schema,
                304: z.optional(z.null()),
                404: z.object({
                    error: z.literal('Key not found')
                }),
                400: z.object({
                    error: z.literal('Invalid parameters')
                }),
                426: AccountStoredContentUpgradeRequiredV1Schema,
                500: z.object({
                    error: z.literal('Failed to get value')
                })
            }
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { key } = request.params;

        try {
            const result = await kvGet({ uid: userId }, key);

            if (!result) {
                return reply.code(404).send({ error: 'Key not found' });
            }
            if (
                !readAccountStoredContentCompatibilityForHttpRequest(request)
                    .supportsCurrentProtocol
                && containsCurrentAccountJsonKvStoredContent([result])
            ) {
                await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
                    request,
                    reply,
                );
                return;
            }
            await assertAccountJsonKvReadStoredContentMatchesAccount(
                userId,
                [result],
            );

            const etag = makeHttpEntityTag(JSON.stringify(["kv:v1", result.key, result.version]));
            reply.header("ETag", etag);
            if (matchesHttpIfNoneMatch(request.headers["if-none-match"], etag)) {
                return reply.code(304).send(undefined);
            }
            return reply.send(recordAssembledResponse(KvGet200Schema, result));
        } catch (error) {
            if (error instanceof AccountScopedKvReservedKeyError) {
                return reply.code(400).send({ error: 'Invalid parameters' });
            }
            if (error instanceof AccountJsonKvStoredContentModeMismatchError) {
                return reply.code(400).send({ error: 'Invalid parameters' });
            }
            log({ module: 'api', level: 'error' }, `Failed to get KV value: ${error}`);
            return reply.code(500).send({ error: 'Failed to get value' });
        }
    });

    // GET /v1/kv - List key-value pairs with optional prefix filter
    app.get('/v1/kv', {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "kv.list"),
        },
        schema: {
            querystring: z.object({
                prefix: z.optional(z.string()),
                afterKey: z.optional(z.string()),
                limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(1000)), 100)
            }),
            response: {
                200: KvList200Schema,
                304: z.optional(z.null()),
                400: z.object({
                    error: z.literal('Invalid parameters')
                }),
                426: AccountStoredContentUpgradeRequiredV1Schema,
                500: z.object({
                    error: z.literal('Failed to list items')
                })
            }
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { prefix, limit, afterKey } = request.query;

        try {
            const result = await kvList({ uid: userId }, { prefix, limit, afterKey });
            if (
                !readAccountStoredContentCompatibilityForHttpRequest(request)
                    .supportsCurrentProtocol
                && containsCurrentAccountJsonKvStoredContent(result.items)
            ) {
                await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
                    request,
                    reply,
                );
                return;
            }
            await assertAccountJsonKvReadStoredContentMatchesAccount(
                userId,
                result.items,
            );
            const etag = makeHttpEntityTag(JSON.stringify([
                "kv-list:v1",
                prefix ?? null,
                afterKey ?? null,
                limit,
                result.items.map(item => [item.key, item.version]),
            ]));
            reply.header("ETag", etag);
            if (matchesHttpIfNoneMatch(request.headers["if-none-match"], etag)) {
                return reply.code(304).send(undefined);
            }
            return reply.send(recordAssembledResponse(KvList200Schema, result));
        } catch (error) {
            if (error instanceof AccountScopedKvReservedKeyError) {
                return reply.code(400).send({ error: 'Invalid parameters' });
            }
            if (error instanceof AccountJsonKvStoredContentModeMismatchError) {
                return reply.code(400).send({ error: 'Invalid parameters' });
            }
            log({ module: 'api', level: 'error' }, `Failed to list KV items: ${error}`);
            return reply.code(500).send({ error: 'Failed to list items' });
        }
    });

    // POST /v1/kv/bulk - Bulk get values
    app.post('/v1/kv/bulk', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({
                keys: z.array(z.string()).check(z.minLength(1), z.maxLength(ACCOUNT_KV_BULK_READ_MAX))
            }),
            response: {
                200: KvBulk200Schema,
                400: z.object({
                    error: z.literal('Invalid parameters')
                }),
                426: AccountStoredContentUpgradeRequiredV1Schema,
                500: z.object({
                    error: z.literal('Failed to get values')
                })
            }
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { keys } = request.body;

        try {
            const result = await kvBulkGet({ uid: userId }, keys);
            if (
                !readAccountStoredContentCompatibilityForHttpRequest(request)
                    .supportsCurrentProtocol
                && containsCurrentAccountJsonKvStoredContent(result.values)
            ) {
                await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
                    request,
                    reply,
                );
                return;
            }
            await assertAccountJsonKvReadStoredContentMatchesAccount(
                userId,
                result.values,
            );
            return reply.send(recordAssembledResponse(KvBulk200Schema, result));
        } catch (error) {
            if (error instanceof AccountScopedKvReservedKeyError) {
                return reply.code(400).send({ error: 'Invalid parameters' });
            }
            if (error instanceof AccountJsonKvStoredContentModeMismatchError) {
                return reply.code(400).send({ error: 'Invalid parameters' });
            }
            log({ module: 'api', level: 'error' }, `Failed to bulk get KV values: ${error}`);
            return reply.code(500).send({ error: 'Failed to get values' });
        }
    });

    // PUT /v1/kv - Atomic batch mutation
    app.post('/v1/kv', {
        preHandler: app.authenticate,
        schema: {
            body: KvMutationRequestSchema,
            response: {
                200: KvMutate200Schema,
                409: z.union([AccountScopedWritePolicyChangedResponseSchema, z.object({
                    success: z.literal(false),
                    errors: z.array(z.object({
                        key: z.string(),
                        error: z.literal('version-mismatch'),
                        version: z.number(),
                        value: z.nullable(z.string())
                    }))
                })]),
                400: z.object({
                    error: z.literal('Invalid parameters')
                }),
                426: AccountStoredContentUpgradeRequiredV1Schema,
                500: z.object({
                    error: z.literal('Failed to mutate values')
                }),
                503: z.object({
                    error: z.literal('transaction-unavailable'),
                    retryAfterMs: z.number(),
                }),
            }
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { mutations } = request.body;

        try {
            const compatibility =
                readAccountStoredContentCompatibilityForHttpRequest(request);
            const result = await kvMutate(
                { uid: userId },
                mutations,
                {
                    supportsCurrentProtocol:
                        compatibility.supportsCurrentProtocol,
                },
            );

            if (!result.success) {
                return reply.code(409).send({
                    success: false as const,
                    errors: result.errors!
                });
            }

            return reply.send(recordAssembledResponse(KvMutate200Schema, {
                success: true as const,
                results: result.results!,
            }));
        } catch (error) {
            if (error instanceof AccountScopedKvReservedKeyError) {
                return reply.code(400).send({ error: 'Invalid parameters' });
            }
            if (error instanceof AccountScopedWritePolicyChangedError) {
                return reply.code(409).send({ error: error.code, currentness: error.currentness });
            }
            if (error instanceof AccountJsonKvStoredContentUpgradeRequiredError) {
                await enforceCurrentAccountStoredContentCompatibilityForHttpRequest(
                    request,
                    reply,
                );
                return;
            }
            if (error instanceof AccountJsonKvStoredContentModeMismatchError) {
                return reply.code(400).send({ error: 'Invalid parameters' });
            }
            if (isTransactionStorageError(error)) {
                return sendTransactionUnavailable(reply, { error: 'transaction-unavailable', retryAfterMs: 1_000 });
            }
            log({ module: 'api', level: 'error' }, `Failed to mutate KV values: ${error}`);
            return reply.code(500).send({ error: 'Failed to mutate values' });
        }
    });
}
