import { API_TOKEN_PRESENT_USER_REFUSAL } from "@happier-dev/protocol/auth/accountApiTokenCredentialV1";
import type { FastifyRequest } from "fastify";
import type { ActionId } from "@happier-dev/protocol/actions/actionIds";
import { getActionSpec } from "@happier-dev/protocol/actions/actionSpecs";
import {
    bindHomeDomainActionHttpRequestV1,
    isHomeDomainActionIdV1,
    readHomeDomainActionErrorV1,
} from "@happier-dev/protocol/actions/homeDomainActionFamily";

import type { Fastify } from "@/app/api/types";
import { runWithAdmittedInternalMcpDispatch } from "@/app/api/utils/enableAuthentication";

type HomeDomainActionResult =
    | Readonly<{ ok: true; result: unknown }>
    | Readonly<{ ok: false; errorCode: string; error: string; details?: unknown; httpStatus?: number; message?: string }>;

function tryParseJson(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

/** Reaches the bound Home route with the caller identity already admitted by its Action surface. */
export async function executeAdmittedHomeDomainAction(
    app: Fastify,
    request: FastifyRequest,
    actionId: ActionId,
    input: unknown,
): Promise<HomeDomainActionResult | null> {
    if (!isHomeDomainActionIdV1(actionId)) {
        return null;
    }
    const spec = getActionSpec(actionId);
    if (!spec.serverTransport) {
        return null;
    }
    let bound: ReturnType<typeof bindHomeDomainActionHttpRequestV1>;
    try {
        bound = bindHomeDomainActionHttpRequestV1(actionId, input);
    } catch (error) {
        return { ok: false, errorCode: "invalid_parameters", error: "invalid_parameters", message: error instanceof Error ? error.message : "Invalid action input" };
    }
    const injected = await runWithAdmittedInternalMcpDispatch(
        {
            actionId,
            sourceRequest: request,
            targetMethod: bound.method,
            targetUrl: bound.path,
        },
        (internalHeaders) => app.inject({
            method: bound.method as "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
            url: bound.path,
            headers: {
                ...internalHeaders,
                ...(bound.body !== undefined ? { "content-type": "application/json" } : {}),
            },
            ...(bound.body !== undefined ? { payload: bound.body } : {}),
        }),
    );
    const parsedBody = injected.body.length > 0 ? tryParseJson(injected.body) : null;
    if (injected.statusCode >= 200 && injected.statusCode < 300) {
        return { ok: true, result: parsedBody };
    }
    if (
        injected.statusCode === 404
        && parsedBody !== null
        && typeof parsedBody === "object"
        && "message" in parsedBody
        && typeof parsedBody.message === "string"
        && parsedBody.message.startsWith("Route ")
    ) {
        // Route not mounted on this Fastify instance; let daemon dispatcher handle if available.
        return null;
    }
    const domainError = readHomeDomainActionErrorV1(parsedBody);
    const errorCode = domainError?.code ?? ((
        parsedBody !== null
        && typeof parsedBody === "object"
        && "error" in parsedBody
        && typeof parsedBody.error === "string"
    ) ? parsedBody.error : "action_failed");
    return {
        ok: false,
        errorCode,
        error: errorCode === "present_user_required" && request.apiTokenPrincipal ? API_TOKEN_PRESENT_USER_REFUSAL : errorCode,
        ...(domainError ? { details: domainError.details } : { httpStatus: injected.statusCode }),
    };
}
