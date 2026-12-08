import {
    ACCOUNT_AVATAR_ACCEPTED_MIME_TYPES_V1,
    ACCOUNT_AVATAR_MAX_SOURCE_BASE64_LENGTH_V1,
    ACCOUNT_AVATAR_REQUEST_MAX_BODY_BYTES_V1,
    AccountAvatarSetRequestV1Schema,
    AccountAvatarUpdateErrorV1Schema,
    AccountAvatarUpdateResponseV1Schema,
} from "@happier-dev/protocol/account/profile";

import { removeAccountAvatar, setAccountAvatar, type AccountAvatarError } from "@/app/account/profile/accountAvatar";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { recordAssembledResponse } from "@/app/api/utils/enableSchemaValidation";
import { type Fastify } from "../../types";

function avatarErrorStatus(error: AccountAvatarError): 400 | 413 | 415 | 503 {
    if (error === "unsupported-avatar-format") return 415;
    if (error === "avatar-too-large") return 413;
    if (error === "avatar-storage-unavailable") return 503;
    return 400;
}

function classifyValidationError(body: unknown): AccountAvatarError {
    if (body && typeof body === "object" && !Array.isArray(body)) {
        const record = body as Record<string, unknown>;
        const image = record.image;
        if (image && typeof image === "object" && !Array.isArray(image)) {
            const imageRecord = image as Record<string, unknown>;
            if (
                typeof imageRecord.mimeType === "string"
                && !(ACCOUNT_AVATAR_ACCEPTED_MIME_TYPES_V1 as readonly string[]).includes(imageRecord.mimeType)
            ) {
                return "unsupported-avatar-format";
            }
            if (
                typeof imageRecord.dataBase64 === "string"
                && imageRecord.dataBase64.length > ACCOUNT_AVATAR_MAX_SOURCE_BASE64_LENGTH_V1
            ) {
                return "avatar-too-large";
            }
        }
    }
    return "invalid-avatar";
}

export function registerAccountAvatarRoutes(app: Fastify): void {
    app.post("/v1/account/avatar", {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.profile") },
        attachValidation: true,
        bodyLimit: ACCOUNT_AVATAR_REQUEST_MAX_BODY_BYTES_V1,
        schema: {
            body: AccountAvatarSetRequestV1Schema,
            response: {
                200: AccountAvatarUpdateResponseV1Schema,
                400: AccountAvatarUpdateErrorV1Schema,
                413: AccountAvatarUpdateErrorV1Schema,
                415: AccountAvatarUpdateErrorV1Schema,
                503: AccountAvatarUpdateErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        if (request.validationError) {
            const error = classifyValidationError(request.body);
            return reply.code(avatarErrorStatus(error)).send({ error });
        }

        const result = await setAccountAvatar({
            accountId: request.userId,
            image: request.body.image,
        });
        if (!result.ok) {
            return reply.code(avatarErrorStatus(result.error)).send({ error: result.error });
        }
        return reply.send(recordAssembledResponse(AccountAvatarUpdateResponseV1Schema, result.response));
    });

    app.delete("/v1/account/avatar", {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, "account.profile") },
        schema: {
            response: {
                200: AccountAvatarUpdateResponseV1Schema,
            },
        },
    }, async (request, reply) => {
        const result = await removeAccountAvatar({ accountId: request.userId });
        if (!result.ok) {
            return reply.code(avatarErrorStatus(result.error)).send({ error: result.error });
        }
        return reply.send(recordAssembledResponse(AccountAvatarUpdateResponseV1Schema, result.response));
    });
}
