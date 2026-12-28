import { PluginAccountStorageMutationRequestV1Schema, PluginAccountStorageMutationResponseV1Schema, PluginAccountStorageReadResponseV1Schema, PluginAccountStorageUnavailableV1Schema } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { PluginIdSchema } from '@happier-dev/protocol/plugins/plugin-id';
import { z } from "zod/mini";

import {
    mutatePluginAccountStorage,
    readPluginAccountStorage,
} from "@/app/kv/pluginAccountStorage";
import { readAccountStoredContentCompatibilityForHttpRequest } from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { sendJsonWithHttpEntityTag } from "@/app/api/utils/httpEntityTag";
import { asServerProtocolZod } from "@/app/api/utils/protocolComposableZodAdapter";
import { isTransactionStorageError } from '@/storage/transactionErrors';
import { log } from "@/utils/logging/log";

import { type Fastify } from "../../types";

const PluginAccountStorageRouteParamsSchema = z.strictObject({
    pluginId: asServerProtocolZod(PluginIdSchema),
});

const InvalidParamsSchema = z.strictObject({
    error: z.literal("invalid-params"),
});

const InternalErrorSchema = z.strictObject({
    error: z.literal("internal"),
});

/** The plugin Account KV route; the plugin id comes only from this path. */
export const PLUGIN_ACCOUNT_STORAGE_HTTP_PATH = "/v1/account/plugin-storage/:pluginId";
const PLUGIN_ACCOUNT_STORAGE_HTTP_PATH_PREFIX = PLUGIN_ACCOUNT_STORAGE_HTTP_PATH.slice(0, -":pluginId".length);

/** The plugin id an exact KV route path names, or null for any other path. */
export function readPluginAccountStorageHttpPathPluginId(path: string): string | null {
    if (!path.startsWith(PLUGIN_ACCOUNT_STORAGE_HTTP_PATH_PREFIX)) return null;
    try {
        const params = PluginAccountStorageRouteParamsSchema.safeParse({
            pluginId: decodeURIComponent(path.slice(PLUGIN_ACCOUNT_STORAGE_HTTP_PATH_PREFIX.length)),
        });
        return params.success && path === `${PLUGIN_ACCOUNT_STORAGE_HTTP_PATH_PREFIX}${encodeURIComponent(params.data.pluginId)}`
            ? params.data.pluginId : null;
    } catch {
        return null;
    }
}

function unavailable() {
    return { error: "plugin_account_storage_unavailable" as const };
}

function readResponseForStorageResult(
    result: Awaited<ReturnType<typeof readPluginAccountStorage>>,
) {
    if (result.status === "absent" || result.status === "deleted") return result;
    if (result.status !== "present") return null;
    return {
        status: "present" as const,
        revision: result.revision,
        content: result.envelope,
    };
}

/**
 * The only authenticated public transport for a plugin's one opaque Account
 * row. It binds Account identity from auth and plugin identity from the route;
 * public generic KV remains unable to address the physical UserKV key.
 */
export function registerPluginAccountStorageRoutes(app: Fastify): void {
    app.get(PLUGIN_ACCOUNT_STORAGE_HTTP_PATH, {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.settings"),
        },
        schema: {
            params: PluginAccountStorageRouteParamsSchema,
            response: {
                200: PluginAccountStorageReadResponseV1Schema,
                304: z.undefined(),
                400: InvalidParamsSchema,
                503: PluginAccountStorageUnavailableV1Schema,
                500: InternalErrorSchema,
            },
        },
    }, async (request, reply) => {
        if (!readAccountStoredContentCompatibilityForHttpRequest(request).supportsPluginDataProtocol) {
            return reply.code(503).send(unavailable());
        }
        try {
            const result = await readPluginAccountStorage({
                accountId: request.userId,
                pluginId: request.params.pluginId,
            });
            const response = readResponseForStorageResult(result);
            if (response === null) return reply.code(503).send(unavailable());
            return sendJsonWithHttpEntityTag(request, reply, response);
        } catch (error) {
            if (isTransactionStorageError(error)) return reply.code(503).send(unavailable());
            log({ module: "api", level: "error", errorName: error instanceof Error ? error.name : undefined }, "Failed to read plugin account storage");
            return reply.code(500).send({ error: "internal" });
        }
    });

    app.post(PLUGIN_ACCOUNT_STORAGE_HTTP_PATH, {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.settings"),
        },
        schema: {
            params: PluginAccountStorageRouteParamsSchema,
            body: PluginAccountStorageMutationRequestV1Schema,
            response: {
                200: PluginAccountStorageMutationResponseV1Schema,
                400: InvalidParamsSchema,
                503: PluginAccountStorageUnavailableV1Schema,
                500: InternalErrorSchema,
            },
        },
    }, async (request, reply) => {
        if (!readAccountStoredContentCompatibilityForHttpRequest(request).supportsPluginDataProtocol) {
            return reply.code(503).send(unavailable());
        }
        try {
            const result = await mutatePluginAccountStorage({
                accountId: request.userId,
                pluginId: request.params.pluginId,
                expectedRevision: request.body.expectedRevision,
                envelope: request.body.content,
            });
            if (result.status === "updated") {
                return reply.send({ status: result.status, revision: result.revision });
            }
            if (result.status === "conflict") {
                return reply.send({ status: result.status, revision: result.revision < 0 ? "absent" : result.revision });
            }
            return reply.code(503).send(unavailable());
        } catch (error) {
            if (isTransactionStorageError(error)) return reply.code(503).send(unavailable());
            log({ module: "api", level: "error", errorName: error instanceof Error ? error.name : undefined }, "Failed to update plugin account storage");
            return reply.code(500).send({ error: "internal" });
        }
    });
}
