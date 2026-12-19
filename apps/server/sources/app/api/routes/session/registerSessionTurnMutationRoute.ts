import { SessionTurnMutationReceiptV1Schema, SessionTurnMutationV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { SessionTeamCredentialBindingRejectionV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { projectSessionTurnWaitingHttpResponse } from '@/app/clientCompatibility/sessionTurnWaitingCompatibility';
import { createScopedHttpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
import { z } from "zod/mini";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { applySessionTurnMutation } from "@/app/session/sessionWriteService";
import { publishSessionTurnMutationAfterCommit } from "@/app/session/turns/publishSessionTurnMutationUpdate";
import { type Fastify } from "../../types";
import { PRESENT_USER_REQUIRED_ERROR } from "@/app/api/utils/apiTokenRouteAdmission";
import { readSessionTurns } from './readSessionTurns';
export { readSessionTurns } from './readSessionTurns';

const sessionTurnsEntityTagOnSend = createScopedHttpEntityTagOnSend({
    varyHeaders: ['Authorization', ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER],
    resolveScopeKey: (request) => {
        const authRequest = request as {
            url?: string;
            userId?: string;
            authTokenKind?: string;
            authAuthority?: string;
            authMachineId?: string | null;
            apiTokenPrincipal?: { principalId?: string; credentialId?: string };
            sessionRuntimePrincipal?: { sessionId?: string; machineId?: string };
        };
        if (!authRequest.userId) return null;
        return JSON.stringify([
            'session-turns:v1',
            authRequest.url ?? null,
            authRequest.userId,
            authRequest.authTokenKind ?? null,
            authRequest.authAuthority ?? null,
            authRequest.authMachineId ?? null,
            authRequest.apiTokenPrincipal?.principalId ?? null,
            authRequest.apiTokenPrincipal?.credentialId ?? null,
            authRequest.sessionRuntimePrincipal?.sessionId ?? null,
            authRequest.sessionRuntimePrincipal?.machineId ?? null,
            request.headers[ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER] ?? null,
        ]);
    },
});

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
        const parsed = SessionTurnMutationV1Schema.safeParse(request.body);
        if (!parsed.success || parsed.data.sessionId !== sessionId) {
            return reply.code(400).send({ error: "Invalid parameters" });
        }

        const applyStartedAt = Date.now();
        const result = await applySessionTurnMutation({
            actorUserId: userId,
            mutation: parsed.data,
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
            action: parsed.data.action, applyStartedAtMs: applyStartedAt, committedAtMs: committedAt,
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
                turnIds: z.optional(z.union([
                    z.string().check(z.trim(), z.minLength(1)),
                    z.array(z.string().check(z.trim(), z.minLength(1))).check(z.minLength(1)),
                ])),
            }),
            response: {
                200: SessionTurnsProjectionV1Schema,
                304: z.undefined(),
                404: z.object({ error: z.literal("Session not found") }),
            },
        },
    }, async (request, reply) => {
        const turnIds = request.query.turnIds === undefined ? undefined
            : typeof request.query.turnIds === 'string' ? [request.query.turnIds] : request.query.turnIds;
        const result = await readSessionTurns({ userId: request.userId, sessionId: request.params.sessionId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            ...(turnIds ? { turnIds } : { recentCommittedTurns: request.query.recentCommittedTurns }) });
        return reply.code(result.status).send(result.body);
    });
}
