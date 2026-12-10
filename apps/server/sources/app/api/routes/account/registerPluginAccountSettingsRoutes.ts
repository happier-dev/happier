import { PluginAccountSettingsMutationRequestV1Schema, PluginAccountSettingsMutationResponseV1Schema, PluginAccountSettingsReadResponseV1Schema, PluginAccountSettingsStorageUnavailableV1Schema } from '@happier-dev/protocol/plugins/settings/accountSettingsV1';
import { PluginIdSchema } from '@happier-dev/protocol/plugins/plugin-id';
import { z } from "zod/mini";

import {
    mutatePluginDeclarativeSettings,
    readPluginDeclarativeSettings,
} from "@/app/kv/pluginDeclarativeSettingsStorage";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { sendJsonWithHttpEntityTag } from "@/app/api/utils/httpEntityTag";
import { asServerProtocolZod } from "@/app/api/utils/protocolComposableZodAdapter";
import { isTransactionStorageError } from '@/storage/transactionErrors';

import { type Fastify } from "../../types";

const PluginAccountSettingsRouteParamsSchema = z.strictObject({
    pluginId: asServerProtocolZod(PluginIdSchema),
});

const InvalidParamsSchema = z.strictObject({
    error: z.literal("invalid-params"),
});

const InternalErrorSchema = z.strictObject({
    error: z.literal("internal"),
});

function unavailable() {
    return { error: "plugin_account_settings_storage_unavailable" as const };
}

function readResponseForStorageResult(result: Awaited<ReturnType<typeof readPluginDeclarativeSettings>>) {
    if (result.status === "absent" || result.status === "deleted") return result;
    if (result.status !== "present") return null;
    return {
        status: "present" as const,
        revision: result.revision,
        content: result.envelope,
    };
}

/**
 * The reserved `(accountId, pluginId)` Settings row is intentionally exposed
 * only through this typed route. Generic KV remains unable to enumerate or
 * mutate this domain.
 */
export function registerPluginAccountSettingsRoutes(app: Fastify): void {
    app.get("/v1/account/plugin-settings/:pluginId", {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.settings"),
        },
        schema: {
            params: PluginAccountSettingsRouteParamsSchema,
            response: {
                200: PluginAccountSettingsReadResponseV1Schema,
                304: z.undefined(),
                400: InvalidParamsSchema,
                503: PluginAccountSettingsStorageUnavailableV1Schema,
                500: InternalErrorSchema,
            },
        },
    }, async (request, reply) => {
        try {
            const result = await readPluginDeclarativeSettings({
                accountId: request.userId,
                pluginId: request.params.pluginId,
            });
            const response = readResponseForStorageResult(result);
            if (response === null) {
                return reply.code(503).send(unavailable());
            }
            return sendJsonWithHttpEntityTag(request, reply, response);
        } catch (error) {
            if (isTransactionStorageError(error)) return reply.code(503).send(unavailable());
            return reply.code(500).send({ error: "internal" });
        }
    });

    app.post("/v1/account/plugin-settings/:pluginId", {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.settings"),
        },
        schema: {
            params: PluginAccountSettingsRouteParamsSchema,
            body: PluginAccountSettingsMutationRequestV1Schema,
            response: {
                200: PluginAccountSettingsMutationResponseV1Schema,
                400: InvalidParamsSchema,
                503: PluginAccountSettingsStorageUnavailableV1Schema,
                500: InternalErrorSchema,
            },
        },
    }, async (request, reply) => {
        try {
            const result = await mutatePluginDeclarativeSettings({
                accountId: request.userId,
                pluginId: request.params.pluginId,
                expectedRevision: request.body.expectedRevision,
                envelope: request.body.content,
            });
            if (result.status === "updated") {
                return reply.send({ status: result.status, revision: result.revision });
            }
            if (result.status === "conflict") {
                // An absent UserKV row reports version -1 from the CAS layer;
                // project it onto the public 'absent' sentinel matching expectedRevision.
                return reply.send({
                    status: result.status,
                    revision: result.revision < 0 ? "absent" : result.revision,
                });
            }
            return reply.code(503).send(unavailable());
        } catch (error) {
            if (isTransactionStorageError(error)) return reply.code(503).send(unavailable());
            return reply.code(500).send({ error: "internal" });
        }
    });
}
