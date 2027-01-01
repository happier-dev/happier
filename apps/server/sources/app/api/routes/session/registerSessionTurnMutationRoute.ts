import { SessionTurnMutationReceiptV1Schema, SessionTurnMutationV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { SessionTeamCredentialBindingRejectionV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { projectSessionTurnWaitingHttpResponse } from '@/app/clientCompatibility/sessionTurnWaitingCompatibility';
import { createAccountScopedHttpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
import { z } from "zod/mini";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { applySessionTurnMutation } from "@/app/session/sessionWriteService";
import { publishSessionTurnMutationAfterCommit } from "@/app/session/turns/publishSessionTurnMutationUpdate";
import { type Fastify } from "../../types";
import { PRESENT_USER_REQUIRED_ERROR } from "@/app/api/utils/apiTokenRouteAdmission";
import { readSessionTurns } from './readSessionTurns';
export { readSessionTurns } from './readSessionTurns';

const sessionTurnsEntityTagOnSend = createAccountScopedHttpEntityTagOnSend(
    'session-turns:v1',
    [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER],
);

export function registerSessionTurnMutationRoute(app: Fastify) {
    app.post("/v1/sessions/:sessionId/turns/mutations", {
        preHandler: app.authenticate,
        config: { restrictedCredentialBinding: { scope: "session", session: "params.sessionId" } },
        schema: {
            params: z.object({ sessionId: z.string() }),
            body: SessionTurnMutationV1Schema,
            response: {
                200: z.object({
                    success: z.literal(true),
                    applied: z.boolean(),
                    reason: z.optional(z.string()),
                    receipt: SessionTurnMutationReceiptV1Schema,
                }),
                400: z.object({
                    error: z.literal("Invalid parameters"),
                    code: z.optional(z.string()),
                    reason: z.optional(SessionTeamCredentialBindingRejectionV1Schema),
                }),
                403: z.union([
                    z.object({ error: z.literal("Forbidden") }),
                    z.object({ error: z.literal(PRESENT_USER_REQUIRED_ERROR) }),
                ]),
                404: z.object({ error: z.literal("Session not found") }),
                429: z.object({
                    error: z.literal("concurrent_interactive_runs_limit"),
                    code: z.literal("concurrent_interactive_runs_limit"),
                    limit: z.optional(z.int()),
                    current: z.optional(z.int()),
                }),
                500: z.object({ error: z.literal("Failed to update session") }),
                503: z.object({
                    error: z.literal("plan_config_unavailable"),
                    code: z.literal("plan_config_unavailable"),
                }),
            },
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;
        const mutation = request.body;
        if (mutation.sessionId !== sessionId) {
            return reply.code(400).send({ error: "Invalid parameters" });
        }

        const applyStartedAt = Date.now();
        const result = await applySessionTurnMutation({
            actorUserId: userId,
            mutation,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        const committedAt = Date.now();

        if (!result.ok) {
            if (result.error === "invalid-params") {
                if (result.code === "concurrent_interactive_runs_limit") {
                    return reply.code(429).send({
                        error: result.code,
                        code: result.code,
                        ...(result.limit !== undefined ? { limit: result.limit } : {}),
                        ...(result.current !== undefined ? { current: result.current } : {}),
                    });
                }
                if (result.code === "plan_config_unavailable") {
                    return reply.code(503).send({ error: result.code, code: result.code });
                }
                return reply.code(400).send({
                    error: "Invalid parameters",
                    ...(result.code ? { code: result.code } : {}),
                    ...(result.reason ? { reason: result.reason } : {}),
                });
            }
            if (result.error === "forbidden") return reply.code(403).send({ error: "Forbidden" });
            if (result.error === "session-not-found") return reply.code(404).send({ error: "Session not found" });
            return reply.code(500).send({ error: "Failed to update session" });
        }

        // Acknowledge on commit, like the socket path; the fan-out follows in the Session's commit order.
        const published = publishSessionTurnMutationAfterCommit({
            sessionId, actorUserId: userId, result,
            action: mutation.action, applyStartedAtMs: applyStartedAt, committedAtMs: committedAt,
        });
        reply.send({
            success: true as const,
            applied: result.didApply,
            ...(result.reason ? { reason: result.reason } : {}),
            receipt: result.receipt,
        });
        await published;
        return reply;
    });

    app.get("/v1/sessions/:sessionId/turns", {
        preSerialization: projectSessionTurnWaitingHttpResponse,
        onSend: sessionTurnsEntityTagOnSend,
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
            apiTokenSessionAction: "session.transcript.get",
        },
        schema: {
            params: z.object({ sessionId: z.string() }),
            querystring: z.strictObject({
                recentCommittedTurns: z.optional(z.coerce.number().check(z.int(), z.minimum(1))),
                updatedAfter: z.optional(z.coerce.number().check(z.int(), z.nonnegative())),
                minSeq: z.optional(z.coerce.number().check(z.int(), z.nonnegative())),
                maxSeq: z.optional(z.coerce.number().check(z.int(), z.nonnegative())),
                turnIds: z.optional(z.union([
                    z.string().check(z.trim(), z.minLength(1)),
                    z.array(z.string().check(z.trim(), z.minLength(1))).check(z.minLength(1)),
                ])),
            }).check(z.refine(
                value => (value.minSeq === undefined) === (value.maxSeq === undefined)
                    && (value.minSeq === undefined || value.maxSeq === undefined || value.minSeq <= value.maxSeq),
                { message: 'minSeq and maxSeq must be provided together with minSeq <= maxSeq' },
            )).check(z.refine(
                value => value.recentCommittedTurns === undefined
                    || (value.updatedAfter === undefined && value.turnIds === undefined && value.minSeq === undefined && value.maxSeq === undefined),
                { message: 'recentCommittedTurns cannot be combined with updatedAfter, turnIds, or seq range filters' },
            )),
            response: {
                200: SessionTurnsProjectionV1Schema,
                304: z.undefined(),
                403: z.strictObject({ error: z.literal("team_authentication_required") }),
                404: z.object({ error: z.literal("Session not found") }),
                503: z.strictObject({ error: z.literal("team_authentication_unavailable") }),
            },
        },
    }, async (request, reply) => {
        const turnIds = request.query.turnIds === undefined ? undefined
            : typeof request.query.turnIds === 'string' ? [request.query.turnIds] : request.query.turnIds;
        const seqRange = request.query.minSeq !== undefined && request.query.maxSeq !== undefined
            ? { minSeq: request.query.minSeq, maxSeq: request.query.maxSeq }
            : undefined;
        const result = await readSessionTurns({ userId: request.userId, sessionId: request.params.sessionId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            ...(turnIds !== undefined || request.query.updatedAfter !== undefined || seqRange !== undefined
                ? {
                    ...(turnIds !== undefined ? { turnIds } : {}),
                    ...(request.query.updatedAfter !== undefined ? { updatedAfter: request.query.updatedAfter } : {}),
                    ...(seqRange !== undefined ? { seqRange } : {}),
                }
                : { recentCommittedTurns: request.query.recentCommittedTurns }) });
        return reply.code(result.status).send(result.body);
    });
}
