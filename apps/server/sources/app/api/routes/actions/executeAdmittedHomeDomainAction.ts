import { SESSION_FOLLOW_LIST_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { API_TOKEN_ENCRYPTED_CONTENT_REFUSAL, API_TOKEN_PRESENT_USER_REFUSAL } from "@happier-dev/protocol/auth/accountApiTokenCredentialV1";
import type { FastifyRequest } from "fastify";
import { isSessionOrganizationTagDisplayActionIdV1, WORKFLOW_RUN_CANCEL_ACTION_ID_V1, type ActionId } from "@happier-dev/protocol/actions/actionIds";
import { REVIEW_HUMAN_ACTION_IDS_V1 } from "@happier-dev/protocol/actions/actionIdsReviewHumanV1";
import { FollowListActionInputV1Schema } from "@happier-dev/protocol/sessions/follow/actions";
import { followListIncludesRulesV1 } from "@happier-dev/protocol/sessions/follow/sessionFollowListV1";
import { ListSessionFollowSourcesResponseSchema } from "@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi";
import { ListAccountSessionFollowsResponseV1Schema } from "@happier-dev/protocol/sessions/follow/api";
import { parseSessionFollowActionResponse } from "@happier-dev/protocol/sessions/follow/actionTransport";
import type { SessionArchiveActionResultV1 } from "@happier-dev/protocol/sessions/control/contract";
import { isSessionSectionActionIdV1 } from "@happier-dev/protocol/actions/sessionFolders";
import { getActionSpec } from "@happier-dev/protocol/actions/actionSpecs";
import { ReviewHumanErrorCodeV1Schema, ReviewHumanStateV1Schema } from "@happier-dev/protocol/reviews/reviewHumanV1";
import { openReviewHumanStateV1, reviewVerdictKeyUnavailableError } from "@happier-dev/protocol/reviews/reviewHumanTransportV1";
import { WorkflowRunCancelRequestV1Schema } from "@happier-dev/protocol/workflows/actionsV1";
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from "@happier-dev/protocol/workflows/workflowRunStorageV1";
import {
    bindHomeDomainActionHttpRequestV1,
    isHomeDomainActionIdV1,
    isHomeSessionFollowActionIdV1,
    readHomeDomainActionErrorV1,
    type HomeDomainActionIdV1,
} from "@happier-dev/protocol/actions/homeDomainActionFamily";
import { readActionFailureEnvelope } from "@happier-dev/protocol/actions/executor/actionFailureEnvelope";
import { executeTeamCredentialShareAction } from "@happier-dev/protocol/actions/executor/teamCredentialShare";
import { TEAM_CREDENTIAL_CREATE_ACTION_ID_V1, TEAM_CREDENTIAL_GET_ACTION_ID_V1, TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1 } from "@happier-dev/protocol/teams/credentials/actionIdsV1";
import type { TeamCredentialCreateActionInputV1 } from "@happier-dev/protocol/teams/credentials/actionsV1";
import { TeamCredentialResourceSummaryV1Schema, type TeamCredentialUpdateActionInputV1 } from "@happier-dev/protocol/teams/credentials/resourceV1";

import type { Fastify } from "@/app/api/types";
import { archiveAdmittedSession, resolveSessionArchiveAccessRefusal } from "@/app/session/archive/archiveAdmittedSession";
import { isApiTokenSessionRouteGranted } from "@/app/api/utils/apiTokenRouteAdmission";
import { runWithAdmittedInternalMcpDispatch } from "@/app/api/utils/enableAuthentication";
import { testSavedMtlsConfiguration } from "@/app/auth/providers/mtls/testSavedMtlsConfiguration";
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

/** Executes a Home-domain Action after its surface admits the caller. */
export async function executeAdmittedHomeDomainAction(
    app: Fastify,
    request: FastifyRequest,
    actionId: ActionId,
    input: unknown,
    execution?: Readonly<{ encryptionMode: "plain" | "e2ee"; signal: AbortSignal; namedToken?: boolean }>,
): Promise<HomeDomainActionResult | null> {
    if (!isHomeDomainActionIdV1(actionId) && !isHomeSessionFollowActionIdV1(actionId)) {
        return null;
    }
    const spec = getActionSpec(actionId);
    if (!spec.serverTransport) {
        return null;
    }
    // Home can't open Folder names or encrypt a tag's name; a Machine of the person can.
    if (execution?.encryptionMode === "e2ee" && (isSessionSectionActionIdV1(actionId)
        || isSessionOrganizationTagDisplayActionIdV1(actionId) && spec.requesterAccountContentDemandForInput?.(input, {}))) {
        return { ok: false, errorCode: "e2ee_machine_required",
            error: request.apiTokenPrincipal ? API_TOKEN_ENCRYPTED_CONTENT_REFUSAL : "e2ee_machine_required" };
    }
    if (isSessionSectionActionIdV1(actionId)) {
        if (!execution) return null;
        return executeAdmittedSessionSectionAction({
            request, actionId, input, signal: execution.signal,
            archiveSession: async (sessionId, authentication) => {
                const principal = request.apiTokenPrincipal;
                const grant = principal ? { principal, sessionId, actionId: "session.archive" as const } : null;
                const hasMachineGrant = Boolean(grant?.principal.grant.targets?.machines.length);
                const apiTokenAction = grant && !(hasMachineGrant && isApiTokenSessionRouteGranted(grant))
                    ? { actionId: grant.actionId, targetMachineId: hasMachineGrant
                        ? await app.resolveCurrentSessionMachine?.({ accountId: request.userId, sessionId })
                        : undefined }
                    : undefined;
                // Folder admission cannot supply the grant for an individual Session archive.
                const refusal = await resolveSessionArchiveAccessRefusal({
                    accountId: request.userId,
                    sessionId,
                    authentication: principal ? { ...authentication, apiTokenGrant: principal.grant } : authentication,
                    ...(apiTokenAction ? { apiTokenAction } : {}),
                });
                if (refusal) return { ok: false, errorCode: refusal, error: refusal };

                const archived = await archiveAdmittedSession({
                    accountId: request.userId,
                    sessionId,
                    transport: { io: app.machineDaemonPresence },
                });
                if (!archived.ok) {
                    const code = archived.error === "session-active" ? "session_active"
                        : archived.error === "not-found" ? "session_not_found" : "forbidden";
                    return { ok: false, errorCode: code, error: code };
                }
                return { ok: true, result: { success: true, sessionId, archivedAt: archived.archivedAt,
                    ...(archived.stopOutcome ? { stopOutcome: archived.stopOutcome } : {}) } satisfies SessionArchiveActionResultV1 };
            },
        });
    }
    const shareKind = actionId === TEAM_CREDENTIAL_CREATE_ACTION_ID_V1 ? "create" as const
        : actionId === TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1 ? "update" as const : null;
    if (shareKind) {
        return await executeTeamCredentialShareAtHome(app, request, shareKind, input, execution);
    }
    let bound: ReturnType<typeof bindHomeDomainActionHttpRequestV1>;
    try {
        bound = bindHomeDomainActionHttpRequestV1(actionId, input);
    } catch (error) {
        return { ok: false, errorCode: "invalid_parameters", error: "invalid_parameters", message: error instanceof Error ? error.message : "Invalid action input" };
    }
    if (actionId === "home.mtls.test") {
        // The diagnostic reads the admitted request's connection evidence, which an injected request cannot carry.
        const result = await testSavedMtlsConfiguration({
            actorAccountId: request.userId, raw: request.raw, headers: request.headers, requestIp: request.ip,
        });
        if (result === null) {
            const error = "home_governance_forbidden";
            return { ok: false, errorCode: error, error, details: { error } };
        }
        return { ok: true, result };
    }
    const effect = await executeBoundHomeDomainAction(app, request, actionId, bound, execution?.namedToken);
    if (effect?.ok && actionId === SESSION_FOLLOW_LIST_ACTION_ID_V1) {
        try {
            const list = FollowListActionInputV1Schema.parse(input);
            if (list.direction === "followers") {
                return { ok: true, result: parseSessionFollowActionResponse(actionId, list, effect.result) };
            }
            const rows = list.receiver.kind === "account"
                ? { sources: [], ...ListAccountSessionFollowsResponseV1Schema.parse(effect.result) }
                : { follows: [], ...ListSessionFollowSourcesResponseSchema.parse(effect.result) };
            return { ok: true, result: parseSessionFollowActionResponse(actionId, list, {
                ...rows, rules: [], coverage: rows.continuation || followListIncludesRulesV1(list) ? "partial" : "complete",
            }) };
        } catch {
            return { ok: false, errorCode: "outcome_unknown", error: "outcome_unknown" };
        }
    }
    if (!effect?.ok || (actionId !== REVIEW_HUMAN_ACTION_IDS_V1.get && actionId !== REVIEW_HUMAN_ACTION_IDS_V1.setReviewers)) {
        return effect;
    }
    const state = ReviewHumanStateV1Schema.safeParse(effect.result);
    if (!state.success) return { ok: false, errorCode: "outcome_unknown", error: "outcome_unknown" };
    try {
        return { ok: true, result: await openReviewHumanStateV1(state.data, async () => ({
            mode: "plain",
            seal: async value => ({ t: "plain", v: value }),
            open: async content => {
                // Submission already matched this envelope to the Review's own mode, which can
                // differ from the caller's Account. This Home never holds an encrypted Review's key.
                if (content.t === "plain") return content.v;
                throw reviewVerdictKeyUnavailableError();
            },
        }), { saved: actionId === REVIEW_HUMAN_ACTION_IDS_V1.setReviewers }) };
    } catch (error) {
        const code = ReviewHumanErrorCodeV1Schema.safeParse(error && typeof error === "object" && "code" in error ? error.code : undefined);
        const errorCode = code.success ? code.data : "outcome_unknown";
        return { ok: false, errorCode, error: errorCode };
    }
}

/**
 * A share the Home carries out itself, for a token or a remote MCP client. The Home can't write an
 * encrypted Account's record of shares, so the caller learns that the share still waits for the person.
 */
async function executeTeamCredentialShareAtHome(
    app: Fastify,
    request: FastifyRequest,
    kind: "create" | "update",
    input: unknown,
    execution: Readonly<{ encryptionMode: "plain" | "e2ee"; namedToken?: boolean }> | undefined,
): Promise<HomeDomainActionResult | null> {
    const call = async (homeActionId: HomeDomainActionIdV1, value: unknown): Promise<unknown> => {
        let bound: ReturnType<typeof bindHomeDomainActionHttpRequestV1>;
        try {
            bound = bindHomeDomainActionHttpRequestV1(homeActionId, value);
        } catch (error) {
            return { ok: false, errorCode: "invalid_parameters", error: "invalid_parameters", message: error instanceof Error ? error.message : "Invalid action input" };
        }
        const effect = await executeBoundHomeDomainAction(app, request, homeActionId, bound, execution?.namedToken);
        if (!effect) throw new HomeShareCallEnded(null);
        return effect.ok ? effect.result : effect;
    };
    const host = {
        openRecord: async () => ({ mode: execution?.encryptionMode === "plain" ? "plain" as const : "no_record" as const }),
        readResource: async (resourceId: string) => {
            const resource = await call(TEAM_CREDENTIAL_GET_ACTION_ID_V1, { resourceId });
            const failure = readActionFailureEnvelope(resource);
            if (failure) throw new HomeShareCallEnded(failure);
            return TeamCredentialResourceSummaryV1Schema.parse(resource);
        },
    };
    try {
        const result = await executeTeamCredentialShareAction(kind === "create"
            ? { ...host, kind, input: input as TeamCredentialCreateActionInputV1, callHome: value => call(TEAM_CREDENTIAL_CREATE_ACTION_ID_V1, value) }
            : { ...host, kind, input: input as TeamCredentialUpdateActionInputV1, callHome: value => call(TEAM_CREDENTIAL_UPDATE_ACTION_ID_V1, value) });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
    } catch (error) {
        if (error instanceof HomeShareCallEnded) return error.effect;
        throw error;
    }
}

/** The Home answered before the share could be changed; null when its routes aren't mounted here. */
class HomeShareCallEnded extends Error {
    constructor(readonly effect: HomeDomainActionResult | null) {
        super("The share could not be read");
    }
}

/** Reaches the canonical Run storage owner after the public Cancel Action has admitted the caller. */
export async function executeAdmittedWorkflowRunCancelAction(
    app: Fastify,
    request: FastifyRequest,
    input: unknown,
): Promise<HomeDomainActionResult> {
    const parsed = WorkflowRunCancelRequestV1Schema.safeParse(input);
    if (!parsed.success) {
        return { ok: false, errorCode: "invalid_parameters", error: "invalid_parameters" };
    }
    const effect = await executeBoundHomeDomainAction(app, request, WORKFLOW_RUN_CANCEL_ACTION_ID_V1, {
        method: "POST",
        path: WORKFLOW_RUN_STORAGE_HTTP_PATH,
        body: { operation: "cancel", ...parsed.data },
    });
    if (!effect) throw new Error("Workflow Run storage route is not mounted");
    return effect;
}

async function executeBoundHomeDomainAction(
    app: Fastify,
    request: FastifyRequest,
    actionId: ActionId,
    bound: Readonly<{ method: string; path: string; body: unknown | undefined }>,
    namedToken?: boolean,
): Promise<HomeDomainActionResult | null> {
    const injected = await runWithAdmittedInternalMcpDispatch(
        {
            actionId,
            sourceRequest: request,
            targetMethod: bound.method,
            targetUrl: bound.path,
            namedToken,
        },
        (internalHeaders) => app.inject({
            method: bound.method as "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
            url: bound.path,
            headers: {
                ...internalHeaders,
                ...(bound.body !== undefined ? { "content-type": "application/json" } : {}),
            },
            ...(bound.body !== undefined ? { payload: JSON.stringify(bound.body) } : {}),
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
