import { z } from "zod/mini";
import { SessionArchiveHttpBodyV1Schema, SessionStopOutcomeSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '@happier-dev/protocol/spawnSession';

import { ManagedCreationBusyError } from "@/app/machines/managed/managedCreationBirth";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { prepareSessionAccountCursorLocks } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { archiveAdmittedSession, resolveSessionArchiveAccessRefusal } from "@/app/session/archive/archiveAdmittedSession";
import { PluginInstallationPublisherProofError, verifyPluginInstallationPublisherHeader } from "@/app/plugins/installations/publisherProof";
import { publishCommittedUnarchive, unarchiveSessionInTx } from "@/app/session/archive/unarchiveSessionInTx";
import { inTx } from "@/storage/inTx";
import { AccountRouteAuthenticationForbiddenResponseSchema } from "@/app/api/utils/enableAuthentication";
import { type Fastify } from "../../types";

const ArchiveForbiddenResponseSchema = z.union([
    AccountRouteAuthenticationForbiddenResponseSchema,
    z.object({ error: z.enum(["Forbidden", "team_authentication_required", "team_seat_required"]) }),
]);

export function registerSessionArchiveRoutes(app: Fastify) {
    app.post("/v2/sessions/:sessionId/archive", {
        preHandler: app.authenticate,
        config: {
            apiTokenSessionAction: "session.archive",
            restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
        },
        schema: {
            params: z.object({ sessionId: z.string() }),
            body: SessionArchiveHttpBodyV1Schema,
            response: {
                200: z.object({ success: z.literal(true), archivedAt: z.number(), stopOutcome: z.optional(SessionStopOutcomeSchema) }),
                403: ArchiveForbiddenResponseSchema,
                404: z.object({ error: z.literal("Session not found") }),
                409: z.object({ error: z.literal("session-active") }),
                503: z.object({ error: z.literal("team_authentication_unavailable") }),
            },
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;

        const refusal = await resolveSessionArchiveAccessRefusal({
            accountId: userId, sessionId, authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (refusal) {
            return reply.code(refusal === "team_authentication_unavailable" ? 503 : 403)
                .send({ error: refusal === "forbidden" ? "Forbidden" : refusal });
        }

        const originRunId = request.body?.originRunId;
        let originPublisher: Awaited<ReturnType<typeof verifyPluginInstallationPublisherHeader>> = null;
        if (originRunId !== undefined) {
            try {
                originPublisher = await verifyPluginInstallationPublisherHeader({
                    accountId: userId, request,
                    path: `/v2/sessions/${encodeURIComponent(sessionId)}/archive`, required: true,
                });
            } catch (error) {
                if (!(error instanceof PluginInstallationPublisherProofError)) throw error;
                return reply.code(403).send({ error: "Forbidden" });
            }
            if (!originPublisher) return reply.code(403).send({ error: "Forbidden" });
        }

        const res = await archiveAdmittedSession({
            accountId: userId,
            sessionId,
            transport: { io: app.machineDaemonPresence },
            ...(originRunId !== undefined && originPublisher ? { origin: { runId: originRunId, machineId: originPublisher.machineId } } : {}),
        });
        if (!res.ok) {
            if (res.error === "unavailable") return reply.code(403).send({ error: "Forbidden" });
            if (res.error === "session-active") return reply.code(409).send({ error: "session-active" });
            return reply.code(404).send({ error: "Session not found" });
        }
        // The committed receipt does not wait for realtime delivery.
        reply.send({ success: true, archivedAt: res.archivedAt, ...(res.stopOutcome ? { stopOutcome: res.stopOutcome } : {}) });
        await res.publication;
        return reply;
    });

    app.post("/v2/sessions/:sessionId/unarchive", {
        preHandler: app.authenticate,
        config: {
            apiTokenSessionAction: "session.unarchive",
            restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
        },
        schema: {
            params: z.object({ sessionId: z.string() }),
            response: {
                200: z.object({ success: z.literal(true), archivedAt: z.null() }),
                403: ArchiveForbiddenResponseSchema,
                404: z.object({ error: z.literal("Session not found") }),
                409: z.object({ error: z.literal(SESSION_MANAGED_TARGET_BUSY_CODE) }),
                503: z.object({ error: z.literal("team_authentication_unavailable") }),
            },
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;

        const refusal = await resolveSessionArchiveAccessRefusal({
            accountId: userId, sessionId, authentication: readSessionAccessAuthenticationFromRequest(request),
            apiTokenAction: request.apiTokenSessionActions?.get(sessionId),
        });
        if (refusal) {
            return reply.code(refusal === "team_authentication_unavailable" ? 503 : 403)
                .send({ error: refusal === "forbidden" ? "Forbidden" : refusal });
        }

        const res = await inTx(tx => unarchiveSessionInTx(tx, { sessionId }), {
            transactionClass: "session-unarchive",
            prepare: () => prepareSessionAccountCursorLocks([sessionId], [userId]),
        }).catch((error: unknown) => {
            if (error instanceof ManagedCreationBusyError) return SESSION_MANAGED_TARGET_BUSY_CODE;
            throw error;
        });

        if (typeof res === "string") {
            return reply.code(409).send({ error: SESSION_MANAGED_TARGET_BUSY_CODE });
        }
        if (!res.ok) {
            return reply.code(404).send({ error: "Session not found" });
        }

        reply.send({ success: true, archivedAt: null });
        await publishCommittedUnarchive(sessionId, res);
        return reply;
    });
}
