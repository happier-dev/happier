import { API_TOKEN_PRESENT_USER_REFUSAL } from "@happier-dev/protocol/auth/accountApiTokenCredentialV1";
import type { FastifyRequest } from "fastify";
import type { ActionId } from "@happier-dev/protocol/actions/actionIds";
import { SessionArchiveActionResultV1Schema } from "@happier-dev/protocol/sessions/control/contract";
import { isSessionSectionActionIdV1 } from "@happier-dev/protocol/actions/sessionFolders";
import { getActionSpec } from "@happier-dev/protocol/actions/actionSpecs";
import {
    bindHomeDomainActionHttpRequestV1,
    isHomeDomainActionIdV1,
    readHomeDomainActionErrorV1,
} from "@happier-dev/protocol/actions/homeDomainActionFamily";

import type { Fastify } from "@/app/api/types";
import { runWithAdmittedInternalMcpDispatch } from "@/app/api/utils/enableAuthentication";
import { executeAdmittedSessionSectionAction } from "./executeAdmittedSessionSectionAction";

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
    execution?: Readonly<{ encryptionMode: "plain" | "e2ee"; signal: AbortSignal }>,
): Promise<HomeDomainActionResult | null> {
    if (!isHomeDomainActionIdV1(actionId)) {
        return null;
    }
    const spec = getActionSpec(actionId);
    if (!spec.serverTransport) {
        return null;
    }
    if (isSessionSectionActionIdV1(actionId)) {
        if (!execution) return null;
        if (execution.encryptionMode !== "plain") {
            return request.apiTokenPrincipal
                ? { ok: false, errorCode: "present_user_required", error: API_TOKEN_PRESENT_USER_REFUSAL }
                : { ok: false, errorCode: "e2ee_machine_required", error: "e2ee_machine_required" };
        }
        return executeAdmittedSessionSectionAction({
            request, actionId, input, signal: execution.signal,
            archiveSession: async sessionId => {
                const effect = await executeBoundHomeDomainAction(app, request, "session.archive", {
                    method: "POST", path: `/v2/sessions/${encodeURIComponent(sessionId)}/archive`, body: {},
                });
                if (!effect) return { ok: false, errorCode: "unsupported_action", error: "unsupported_action" };
                if (!effect.ok) {
                    const code = effect.errorCode === "session-active" ? "session_active"
                        : effect.errorCode === "Session not found" ? "session_not_found"
                            : effect.errorCode === "Forbidden" ? "forbidden" : effect.errorCode;
                    return { ...effect, errorCode: code, error: code };
                }
                const result = effect.result;
                const receipt = SessionArchiveActionResultV1Schema.safeParse(
                    result && typeof result === "object" ? { ...result, sessionId } : result,
                );
                return receipt.success ? { ok: true, result: receipt.data }
                    : { ok: false, errorCode: "outcome_unknown", error: "outcome_unknown" };
            },
        });
    }
    let bound: ReturnType<typeof bindHomeDomainActionHttpRequestV1>;
    try {
        bound = bindHomeDomainActionHttpRequestV1(actionId, input);
    } catch (error) {
        return { ok: false, errorCode: "invalid_parameters", error: "invalid_parameters", message: error instanceof Error ? error.message : "Invalid action input" };
    }
    return executeBoundHomeDomainAction(app, request, actionId, bound);
}

async function executeBoundHomeDomainAction(
    app: Fastify,
    request: FastifyRequest,
    actionId: ActionId,
    bound: ReturnType<typeof bindHomeDomainActionHttpRequestV1>,
): Promise<HomeDomainActionResult | null> {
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
