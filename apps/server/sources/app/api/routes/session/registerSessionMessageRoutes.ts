import { SCOPED_WORKFLOW_ORIGIN_REPORT_ROUTE, ScopedWorkflowOriginReportRequestSchema, ScopedWorkflowOriginReportResponseSchema } from '@happier-dev/protocol/workflows/workflowOriginReportV1';
import { deliverScopedWorkflowOriginReportInTx } from '@/app/workflows/scopedWorkflowOriginReport';
import { ackWorkflowRunOriginDeliveryInTx } from '@/app/workflows/workflowRunService';
import { projectSessionDiagnosticContentForRecipient, projectSessionNotDeliveredForRecipient } from '@/app/session/sessionTranscriptPublicationPolicy';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { UsageTimingBoundsV1Schema, UsageWriteTimingBoundsV1Schema } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { projectSessionTurnWaitingCompatibility, projectSessionTurnWaitingHttpResponse } from '@/app/clientCompatibility/sessionTurnWaitingCompatibility';
import { readAccountStoredContentCompatibilityForHttpRequest } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { SessionMessageSelectionSeqV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { makeHttpEntityTag, sendJsonWithHttpEntityTag } from '@/app/api/utils/httpEntityTag';

/**
 * Computes a deterministic structural strong ETag for ordinary transcript pages directly
 * from authoritative row metadata and content fingerprints, avoiding full-body JSON.stringify
 * and 42 KB SHA-256 on unconditional reads while returning 304 with zero serialization on hits.
 * Returns null for projection/tool-output pages so the caller falls back to single-pass serialized ETag.
 */
export function computeSessionMessagePageStructuralEtag(
    sessionId: string,
    body: Readonly<{
        messages: readonly Readonly<Record<string, unknown>>[];
        hasMore: boolean;
        nextBeforeSeq: number | null;
        nextAfterSeq: number | null;
        publicationBlocked?: boolean;
        externalShareableSnapshot?: unknown;
        activity?: unknown;
        selectedMessageSeq?: number;
    }>,
): string | null {
    if (body.externalShareableSnapshot !== undefined || body.activity !== undefined || body.selectedMessageSeq !== undefined) {
        return null;
    }
    const messages = body.messages;
    const len = messages.length;
    let acc = `sm1|${sessionId}|${body.hasMore ? 1 : 0}|${body.nextBeforeSeq ?? ''}|${body.nextAfterSeq ?? ''}|${body.publicationBlocked === undefined ? '' : body.publicationBlocked ? 1 : 0}|${len}`;
    for (let i = 0; i < len; i += 1) {
        const m = messages[i]!;
        if (m.toolOutputPart !== undefined) return null;
        const localIdPart = m.localId === null
            ? 'N'
            : m.localId === undefined
                ? 'U'
                : `S${String(m.localId).length}:${String(m.localId)}`;
        const sidechainPart = m.sidechainId == null ? '' : `${String(m.sidechainId).length}:${String(m.sidechainId)}`;
        acc += `|${String(m.id)}:${String(m.seq)}:${String(m.updatedAt)}:${String(m.createdAt)}:${localIdPart}:${sidechainPart}:${m.messageRole == null ? '' : String(m.messageRole)}`;
        if (m.sourceCreatedAt !== undefined) acc += `:sc${String(m.sourceCreatedAt)}`;
        if (m.sourceUpdatedAt !== undefined) acc += `:su${String(m.sourceUpdatedAt)}`;
        if (m.pendingOwnsTranscript === true) acc += ':p1';
        if (m.externalShareableActor !== undefined) acc += `:ea${String(m.externalShareableActor)}`;
        const toa = m.toolOutputAvailability as { status?: string; days?: number } | undefined;
        if (toa !== undefined) {
            acc += toa.status === 'expired' ? `:te${toa.days ?? ''}` : `:t${toa.status ?? ''}`;
        }
        if (m.accountActor !== undefined) {
            acc += m.accountActor === null ? ':an' : `:a${JSON.stringify(m.accountActor)}`;
        }
        const ref = m.messageActionReference as {
            v?: unknown;
            sessionId?: unknown;
            messageId?: unknown;
            observedRevision?: unknown;
        } | undefined;
        if (ref !== undefined) {
            const rs = String(ref.sessionId ?? '');
            const rm = String(ref.messageId ?? '');
            const rr = String(ref.observedRevision ?? '');
            acc += `:mr${String(ref.v ?? '')}\0${rs.length}:${rs}\0${rm.length}:${rm}\0${rr.length}:${rr}`;
        }
        if (m.reactions !== undefined) acc += `:rx${JSON.stringify(m.reactions)}`;
        if (m.deliveryResolution !== undefined) acc += `:dr${JSON.stringify(m.deliveryResolution)}`;
        if (m.reactionWithdrawn === true) acc += ":reaction-withdrawn";
        if (m.notDelivered !== undefined) acc += `:nd${JSON.stringify(m.notDelivered)}`;
        if (m.followDeliveryProjection !== undefined) acc += `:fd${JSON.stringify(m.followDeliveryProjection)}`;
        if (m.transcriptObservationProvenance !== undefined) acc += `:tp${JSON.stringify(m.transcriptObservationProvenance)}`;
        if (m.surfaceItemReference !== undefined) {
            acc += m.surfaceItemReference === null ? ':srnull' : `:sr${JSON.stringify(m.surfaceItemReference)}`;
        }
        if (m.inputAdmissionReceipt !== undefined) acc += `:ir${JSON.stringify(m.inputAdmissionReceipt)}`;
        const content = m.content as { t?: string; c?: string; v?: unknown } | undefined;
        if (content && content.t === 'encrypted' && typeof content.c === 'string') {
            const c = content.c;
            const cLen = c.length;
            if (cLen <= 64) {
                acc += `:ce${cLen}:${c}`;
            } else {
                const mid = cLen >>> 1;
                acc += `:ce${cLen}:${c.slice(0, 24)}:${c.slice(mid, mid + 16)}:${c.slice(cLen - 24)}`;
            }
        } else if (content !== undefined) {
            acc += `:cp${JSON.stringify(content)}`;
        }
    }
    return makeHttpEntityTag(acc);
}
import { z } from "zod/mini";
import { SESSION_MESSAGE_REACTIONS_PATH, MessageReactionMutationResponseV1Schema, SessionMessageReactionMutationV1Schema } from '@happier-dev/protocol/expressions/reactionsV1';
import { SESSION_HISTORICAL_TRANSCRIPT_IMPORT_MAX_ITEMS, SessionHistoricalTranscriptImportV3Schema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { buildMessageUpdatedUpdate, buildNewMessageUpdate, eventRouter } from "@/app/events/eventRouter";
import { SessionMessageDeliveryResolutionV1Schema, SessionMessageNotDeliveredV1Schema, readStoredSessionMessageDeliveryResolutionV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import { FollowDeliveryProjectionV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowDeliveryProjectionV1';
import { SessionMessageRoleSchema } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { MessageActionDurableResolutionV1Schema, MessageActionReferenceV1Schema } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_PAGE_ROWS_V1 } from '@happier-dev/protocol/sessions/messages/sessionExternalShareableTranscriptV1';
import { SessionMessageAccountActorV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { SessionInputAdmissionReceiptV1Schema, SessionInputRefusalDispositionV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { MachineReachDenialDetailsV1Schema } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { SessionTurnV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 } from '@happier-dev/protocol/sessions/messages/sessionTranscriptPageLimits';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SessionTranscriptObservationProvenanceV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { isSessionAgentTransitionDividerLocalId } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { isHostSentLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { isApprovalResultLocalIdV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { isSessionReactionWakeLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { parseSessionMessageRole } from "@/app/session/messageRole/resolveSessionMessageRole";
import {
    importHistoricalSessionTranscript,
    type HistoricalSessionTranscriptImportItem,
} from "@/app/session/importHistoricalSessionTranscript";
import { resolveSessionMessageAccountActor } from "@/app/session/messages/projectSessionMessageAccountActors";
import { createSessionMessage } from "@/app/session/sessionWriteService";
import { parseSessionMessageSidechainId } from "@/app/session/parseSessionMessageSidechainId";
import { resolveSessionMessageActionLookup } from "@/app/session/sessionMessageActionLookup";
import { SESSION_TRANSCRIPT_PUBLICATION_SELECT } from "@/app/session/sessionTranscriptPublicationPolicy";
import { publishSessionReadyProjectionUpdate } from "@/app/session/ready/publishSessionReadyProjectionUpdate";
import {
    isSessionCollaborationEnabled,
    parsePostgresSessionAccessRawRow,
    POSTGRES_SESSION_ACCESS_PROJECTION_SQL,
    readCurrentSessionAccessForOperation,
    readSessionAccessProjectionRowInTx,
    resolveSessionAccessForOperation,
    type PostgresSessionAccessRawRow,
} from "@/app/session/access/sessionAccess";
import { readSessionAccessAuthenticationFromRequest, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { readRequestMachineDriveCaller } from '@/app/machines/machineDriveReach';
import { TEAM_PRINCIPAL_ROLES_V1 } from '@happier-dev/protocol/teams';
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { db } from "@/storage/db";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import { type Fastify } from "../../types";
import { PRESENT_USER_REQUIRED_ERROR } from "@/app/api/utils/apiTokenRouteAdmission";
import { projectSessionInputAdmissionReceipt } from "@/app/session/messages/sessionInputAdmission";
import { resolveCommittedExternalActionInputMachine } from "@/app/api/socket/externalActionDispatcher";
import { projectSessionFollowWakeBatchDelivery } from "@/app/session/follow/projectSessionFollowWakeBatchDelivery";
import { readSessionMessageRepliesInTx, readSessionMessageReplyInTx, mutateSessionMessageReplyForAccountInTx, listSessionMessageRepliesPendingInTx } from '@/app/session/messages/sessionMessageReply';
import { readCommittedSessionMessageInTx } from '@/app/session/messages/readCommittedSessionMessage';
import { readCommittedHomeSessionInputPicture } from '@/app/session/inputPictures/readCommittedHomeSessionInputPicture';
import { SESSION_MESSAGE_CLAIMED_INPUT_QUERY_V1, SESSION_MESSAGE_RETAINED_INPUT_QUERY_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { SessionMessageReplyReadResultV1Schema, SessionMessageReplyMutationResultV1Schema, SessionMessageReplyPendingPageV1Schema, SessionMessageReplyCapabilityV1Schema, SessionMessageReplyAccountMutationV1Schema,
    SessionMessageReplyReadBatchRequestV1Schema, SessionMessageReplyReadBatchResponseV1Schema,
    SESSION_MESSAGE_REPLY_WAIT_SETTLED_QUERY_V1, SESSION_MESSAGE_REPLY_PUBLICATION_QUERY_V1,
    SESSION_MESSAGE_REPLY_OBSERVE_PUBLISHER_LOSS_QUERY_V1, SessionMessageReplyWaitResultV1Schema,
    SESSION_MESSAGE_REPLY_STOP_AT_PENDING_BLOCK_QUERY_V1, readSessionMessageReplyKnownPendingRequestsV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { waitForSessionMessageReplySettlement } from '@/app/session/messages/waitForSessionMessageReply';
import { readSessionMessagePage } from './readSessionMessagePage';
export { readSessionMessagePage } from './readSessionMessagePage';
import { SessionTranscriptMessagePageResponseSchema, SessionTranscriptStoredContentUnavailableResponseSchema } from './sessionMessagePageProjection';
import { admitResponse, recordAssembledResponse } from '@/app/api/utils/enableSchemaValidation';

const CreateSessionMessageResponse200Schema = z.looseObject({
    didWrite: z.boolean(),
    didUpdate: z.optional(z.boolean()),
    message: z.object({
        id: z.string(),
        seq: z.number().check(z.int(), z.minimum(0)),
        localId: z.nullable(z.string()),
        createdAt: z.number().check(z.int(), z.minimum(0)),
    }),
});

type PostgresActionReferenceResolveRow = PostgresSessionAccessRawRow & Readonly<{
    msg_id: string | null;
    msg_sessionId: string | null;
    msg_seq: number | bigint | null;
    msg_messageRole: string | null;
    msg_updatedAt: Date | string | null;
}>;

let postgresActionReferenceResolveSql: string | undefined;
function getPostgresActionReferenceResolveSql(): string {
    return postgresActionReferenceResolveSql ??= `WITH session_access AS (${POSTGRES_SESSION_ACCESS_PROJECTION_SQL})
SELECT
    sa.*,
    m."id" AS "msg_id",
    m."sessionId" AS "msg_sessionId",
    m."seq" AS "msg_seq",
    m."messageRole" AS "msg_messageRole",
    m."updatedAt" AS "msg_updatedAt"
FROM session_access sa
LEFT JOIN "SessionMessage" m
  ON m."sessionId" = sa."id" AND m."id" = $5`;
}

async function tryResolveSessionMessageActionReferencePostgres(params: Readonly<{
    userId: string;
    sessionId: string;
    reference: z.infer<typeof MessageActionReferenceV1Schema>;
    authentication: SessionAccessAuthentication;
}>): Promise<Awaited<ReturnType<typeof resolveSessionMessageActionLookup>> | null> {
    if (
        resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) !== "postgres"
        || params.authentication.sessionRuntimePrincipal
        || params.authentication.contentDisclosureSessionId
        || params.authentication.apiTokenGrant
    ) {
        return null;
    }
    const rows = await inReadSnapshot(async (tx: Tx) => {
        if (typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe !== "function") {
            return null;
        }
        return tx.$queryRawUnsafe<PostgresActionReferenceResolveRow[]>(
            getPostgresActionReferenceResolveSql(),
            [params.sessionId],
            [params.userId],
            isSessionCollaborationEnabled(),
            [...TEAM_PRINCIPAL_ROLES_V1],
            params.reference.messageId,
        );
    }, { singleStatementRead: true });
    if (rows === null) return null;
    const raw = rows[0];
    if (!raw) return { status: "unavailable" };
    const sessionRow = parsePostgresSessionAccessRawRow(raw);
    const hasCollectiveGrants = sessionRow.accountId !== params.userId
        && sessionRow.grants.some(grant => grant.principalKind === "team" || grant.principalKind === "group");
    if (hasCollectiveGrants) {
        return null;
    }
    const access = await resolveSessionAccessForOperation(db, {
        accountId: params.userId,
        sessionId: params.sessionId,
        authentication: params.authentication,
        capability: "readTranscript",
        row: sessionRow,
    });
    if (access.status !== "allowed") return { status: "unavailable" };
    const messageRow = raw.msg_id === null
        ? null
        : {
            id: raw.msg_id,
            sessionId: raw.msg_sessionId,
            seq: raw.msg_seq === null ? null : Number(raw.msg_seq),
            messageRole: raw.msg_messageRole,
            updatedAt: raw.msg_updatedAt === null
                ? null
                : raw.msg_updatedAt instanceof Date
                    ? raw.msg_updatedAt
                    : new Date(raw.msg_updatedAt),
        };
    return await resolveSessionMessageActionLookup({
        actorUserId: params.userId,
        sessionId: params.sessionId,
        messageId: params.reference.messageId,
        reference: params.reference,
        readAccess: async () => true,
        readMessage: async () => messageRow,
        readPublication: async () => sessionRow,
    });
}

import { requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';
import { setSessionMessageReaction } from '@/app/session/messages/setSessionMessageReaction';
import { isMessageReactionMutationError, statusForMessageReactionMutationError } from '../messageReactionHttpResponse';

const sessionReactionFailureStatus = {
    'session-not-found': 404,
    'team_authentication_required': 403,
    'team_authentication_unavailable': 503,
    'session_access_authentication_required': 403,
    'session_access_authentication_unavailable': 503,
    'team_seat_required': 403,
    'forbidden': 403,
    'invalid-params': 400,
    'internal': 500,
    'transaction-unavailable': 503,
} as const;

import { registerHomeSessionInputPictureRoutes } from './registerHomeSessionInputPictureRoutes';

export function registerSessionMessageRoutes(app: Fastify) {
    app.post(SCOPED_WORKFLOW_ORIGIN_REPORT_ROUTE, {
        preHandler: app.authenticate,
        config: { restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId' } },
        schema: { params: z.strictObject({ sessionId: z.string() }), body: ScopedWorkflowOriginReportRequestSchema,
            response: { 200: ScopedWorkflowOriginReportResponseSchema, 403: z.looseObject({ error: z.string() }) } },
    }, async (request, reply) => {
        const origin = request.restrictedMachineSessionAdmission;
        if (origin?.kind !== 'runtime-call' || origin.sessionId !== request.params.sessionId || origin.accountId !== request.userId) {
            return reply.code(403).send({ error: 'workflow_origin_delivery_unavailable' });
        }
        const report = await inTx(tx => deliverScopedWorkflowOriginReportInTx(tx, origin, request.body, identity =>
            ackWorkflowRunOriginDeliveryInTx(tx, { accountId: origin.accountId, recipientSessionId: origin.sessionId, ...identity })),
        { transactionClass: 'workflow-scoped-origin-report' });
        return report === null ? reply.code(403).send({ error: 'workflow_origin_delivery_unavailable' }) : reply.send(report);
    });

    registerHomeSessionInputPictureRoutes(app);
    app.get('/v1/sessions/:sessionId/messages/:messageId/pictures/:uploadId', {
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId' },
            apiTokenSessionAction: 'session.transcript.get',
        },
        schema: { params: z.object({ sessionId: z.string(), messageId: z.string(), uploadId: z.string() }) },
    }, async (request, reply) => {
        const { sessionId, messageId, uploadId } = request.params;
        const accountId = request.userId;
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        const targetMachineId = authentication.apiTokenGrant
            ? await resolveCommittedExternalActionInputMachine({ accountId, sessionId }) : undefined;
        const { row, accessDecision } = await captureReadSnapshot(tx =>
            readCommittedSessionMessageInTx(tx, { accountId, sessionId, messageId, authentication, targetMachineId }));
        if (accessDecision.status === 'authentication_required') return reply.code(403).send({ error: 'team_authentication_required' });
        if (accessDecision.status === 'authentication_unavailable') return reply.code(503).send({ error: 'team_authentication_unavailable' });
        const picture = await readCommittedHomeSessionInputPicture({ sessionId, uploadId, row });
        if (!picture) return reply.code(404).send({ error: 'picture_not_found' });
        return reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff')
            .type(picture.mimeType).send(picture.bytes);
    });
    // Held reply waits settle as `server_shutdown` before Home stops accepting their responses.
    const shutdown = new AbortController();
    app.addHook('preClose', async () => { shutdown.abort(); });
    const reactionFailureResponse = z.looseObject({ error: z.string() });
    app.put(SESSION_MESSAGE_REACTIONS_PATH, {
        preHandler: [app.authenticate, requirePresentUser, createServerFeatureGatePreHandler('sessions.reactions')],
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.messages') },
        schema: {
            params: z.strictObject({
                sessionId: z.string().check(z.minLength(1)),
                messageId: z.string().check(z.minLength(1)),
            }),
            body: SessionMessageReactionMutationV1Schema,
            response: { 200: MessageReactionMutationResponseV1Schema, '4xx': reactionFailureResponse, '5xx': reactionFailureResponse },
        },
    }, async (request, reply) => {
        const result = await setSessionMessageReaction({
            ...request.params, actorAccountId: request.userId, request: request.body,
            authentication: readSessionAccessAuthenticationFromRequest(request),
        });
        if (result.ok) return reply.send(result.value);
        const { ok: _, ...failure } = result;
        const status = isMessageReactionMutationError(failure.error)
            ? statusForMessageReactionMutationError(failure.error) : sessionReactionFailureStatus[failure.error];
        return reply.code(status).send(failure);
    });


    app.post('/v1/sessions/:sessionId/messages/action-reference/resolve', {
        schema: {
            params: z.object({
                sessionId: z.string(),
            }),
            body: MessageActionReferenceV1Schema,
            response: {
                200: MessageActionDurableResolutionV1Schema,
                404: z.strictObject({ error: z.string() }),
            },
        },
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.messages"),
        },
    }, async (request, reply) => {
        const { sessionId } = request.params;
        const reference = request.body;
        const authentication = readSessionAccessAuthenticationFromRequest(request);

        // The caller supplies one opaque reference only. A mismatched route
        // segment never becomes a second Message identity or an existence
        // oracle.
        if (reference.sessionId !== sessionId) {
            return reply.send({ status: "unavailable" });
        }

        const fastResolution = await tryResolveSessionMessageActionReferencePostgres({
            userId: request.userId,
            sessionId,
            reference,
            authentication,
        });
        if (fastResolution !== null) {
            return reply.send(fastResolution);
        }

        const resolution = await captureReadSnapshot(async (tx) => {
            const sessionRow = await readSessionAccessProjectionRowInTx(tx, sessionId, request.userId);
            const access = await resolveSessionAccessForOperation(tx, { accountId: request.userId,
                sessionId, authentication, capability: 'readTranscript', row: sessionRow });
            if (access.status !== 'allowed' || !sessionRow) return { status: 'unavailable' as const };
            return await resolveSessionMessageActionLookup({
                actorUserId: request.userId,
                sessionId,
                messageId: reference.messageId,
                reference,
                readAccess: async () => access.status === 'allowed',
                readMessage: async (ownedSessionId, messageId) => await tx.sessionMessage.findFirst({
                    where: {
                        id: messageId,
                        sessionId: ownedSessionId,
                    },
                    select: {
                        id: true,
                        sessionId: true,
                        seq: true,
                        messageRole: true,
                        updatedAt: true,
                    },
                }),
                readPublication: async () => sessionRow,
            });
        });
        return reply.send(resolution);
    });

    app.get('/v2/sessions/:sessionId/messages/reply-capability', {
        preHandler: app.authenticate,
        config: { restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId' } },
        schema: { params: z.strictObject({ sessionId: z.string() }), response: { 200: SessionMessageReplyCapabilityV1Schema,
            404: z.strictObject({ error: z.literal('Session not found') }) } },
    }, async (request, reply) => {
        const access = await readCurrentSessionAccessForOperation({ accountId: request.userId, sessionId: request.params.sessionId,
            authentication: readSessionAccessAuthenticationFromRequest(request), capability: 'readTranscript' });
        if (access.status !== 'allowed') return reply.code(404).send({ error: 'Session not found' });
        return reply.send(admitResponse(SessionMessageReplyCapabilityV1Schema, { v: 1, protocolVersions: [1] }));
    });

    app.post('/v2/sessions/messages/replies/read-batch', {
        preHandler: app.authenticate,
        // Account UI transport, like the existing Session read batch. Restricted
        // credentials keep using the exact Session-bound reply endpoint.
        schema: { body: SessionMessageReplyReadBatchRequestV1Schema, response: { 200: SessionMessageReplyReadBatchResponseV1Schema } },
    }, async (request, reply) => {
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        const results = await captureReadSnapshot(tx => readSessionMessageRepliesInTx(tx, {
            requests: request.body.requests, accountId: request.userId, authentication,
        }));
        return reply.header('Cache-Control', 'no-store').send({ results });
    });

    app.get('/v2/sessions/:sessionId/messages/replies/pending', {
        preHandler: app.authenticate,
        config: { restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId' }, apiTokenSessionAction: 'session.transcript.get' },
        schema: { params: z.strictObject({ sessionId: z.string() }), querystring: z.strictObject({ afterLocalId: z.optional(z.string().check(z.minLength(1))) }),
            response: { 200: SessionMessageReplyPendingPageV1Schema } },
    }, async (request, reply) => {
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        const params = { accountId: request.userId, sessionId: request.params.sessionId, afterLocalId: request.query.afterLocalId, authentication };
        const result = await captureReadSnapshot(tx => listSessionMessageRepliesPendingInTx(tx, params));
        return reply.send(result);
    });

    app.post('/v2/sessions/:sessionId/messages/by-local-id/:localId/reply', {
        preHandler: app.authenticate,
        config: { restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId' }, apiTokenSessionAction: 'session.message.send' },
        schema: { params: z.strictObject({ sessionId: z.string(), localId: z.string().check(z.minLength(1)) }),
            body: SessionMessageReplyAccountMutationV1Schema, response: { 200: SessionMessageReplyMutationResultV1Schema } },
    }, async (request, reply) => reply.send(await inTx(tx => mutateSessionMessageReplyForAccountInTx(tx, {
        accountId: request.userId, sessionId: request.params.sessionId, localId: request.params.localId,
        ...request.body, authentication: readSessionAccessAuthenticationFromRequest(request),
    }), { isolationLevel: 'ReadCommitted' })));

    app.get('/v2/sessions/:sessionId/messages/by-local-id/:localId/reply', {
        preHandler: app.authenticate,
        config: { restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId' }, apiTokenSessionAction: 'session.transcript.get' },
        schema: { params: z.strictObject({ sessionId: z.string(), localId: z.string().check(z.minLength(1)) }),
            querystring: z.looseObject({ wait: z.optional(z.unknown()) }),
            response: { 200: z.union([SessionMessageReplyReadResultV1Schema, SessionMessageReplyWaitResultV1Schema]) } },
    }, async (request, reply) => {
        const waits = request.query.wait === SESSION_MESSAGE_REPLY_WAIT_SETTLED_QUERY_V1;
        const admission = request.restrictedMachineSessionAdmission;
        if (admission?.kind === 'runtime-call' && admission.stepReplyUnavailable) {
            const unavailable = { v: 1, status: 'unavailable' } as const;
            return waits ? reply.send({ v: 1, settled: 'reply', reply: unavailable }) : reply.send(unavailable);
        }
        const params = { accountId: request.userId, sessionId: request.params.sessionId, localId: request.params.localId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            observePublisherLoss: request.query.observe === SESSION_MESSAGE_REPLY_OBSERVE_PUBLISHER_LOSS_QUERY_V1 };
        if (!waits) {
            return reply.send(await captureReadSnapshot(tx => readSessionMessageReplyInTx(tx, { ...params,
                includePublicationFacts: request.query.include === SESSION_MESSAGE_REPLY_PUBLICATION_QUERY_V1 })));
        }
        const left = new AbortController();
        const leave = () => { if (!reply.raw.writableFinished) left.abort(); };
        reply.raw.once('close', leave);
        try {
            const knownPendingRequests = readSessionMessageReplyKnownPendingRequestsV1(request.query.pendingRequests);
            const settled = await waitForSessionMessageReplySettlement({ ...params, signal: left.signal, shutdown: shutdown.signal,
                stopAtPendingBlock: request.query.delivery === SESSION_MESSAGE_REPLY_STOP_AT_PENDING_BLOCK_QUERY_V1,
                ...(knownPendingRequests !== undefined ? { knownPendingRequests } : {}) });
            return settled ? reply.send(settled) : reply;
        } finally {
            reply.raw.off('close', leave);
        }
    });

    app.get('/v2/sessions/:sessionId/messages/by-local-id/:localId', {
        schema: {
            params: z.object({
                sessionId: z.string(),
                localId: z.string().check(z.minLength(1)),
            }),
            querystring: z.looseObject({ include: z.optional(z.unknown()) }),
            response: {
                200: z.looseObject({
                    message: z.looseObject({
                        id: z.string(),
                        seq: z.number().check(z.int(), z.minimum(0)),
                        localId: z.nullable(z.string()),
                        sidechainId: z.optional(z.nullable(z.string())),
                        messageRole: z.optional(z.nullable(SessionMessageRoleSchema)),
                        deliveryResolution: z.optional(SessionMessageDeliveryResolutionV1Schema),
                        reactionWithdrawn: z.optional(z.literal(true)),
                        notDelivered: z.optional(SessionMessageNotDeliveredV1Schema),
                        followDeliveryProjection: z.optional(FollowDeliveryProjectionV1Schema),
                        content: z.optional(SessionStoredMessageContentSchema),
                        createdAt: z.number().check(z.int(), z.minimum(0)),
                        updatedAt: z.number().check(z.int(), z.minimum(0)),
                        sourceCreatedAt: z.optional(z.number().check(z.int(), z.minimum(0))),
                        sourceUpdatedAt: z.optional(z.number().check(z.int(), z.minimum(0))),
                        transcriptObservationProvenance: z.optional(SessionTranscriptObservationProvenanceV1Schema),
                        accountActor: z.nullable(SessionMessageAccountActorV1Schema),
                        inputAdmissionReceipt: z.optional(SessionInputAdmissionReceiptV1Schema),
                        acceptedTurnId: z.optional(z.string()),
                        turnStartWitnessId: z.optional(z.string()),
                        turn: z.optional(SessionTurnV1Schema),
                        inputDeliveryIssue: z.optional(SessionRuntimeIssueV1Schema),
                    }),
                }),
                404: z.looseObject({ error: z.string(), inputDisposition: z.optional(SessionInputRefusalDispositionV1Schema) }),
                403: z.union([
                    z.strictObject({ error: z.literal("team_authentication_required") }),
                    z.strictObject({ error: z.literal(PRESENT_USER_REQUIRED_ERROR) }),
                    z.strictObject({ error: z.literal("credential_scope_denied") }),
                ]),
                503: z.strictObject({ error: z.literal("team_authentication_unavailable") }),
            },
        },
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.messages.byLocalId"),
            apiTokenSessionAction: "session.transcript.get",
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId, localId } = request.params;
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        const targetMachineId = authentication.apiTokenGrant
            ? await resolveCommittedExternalActionInputMachine({ accountId: userId, sessionId }) : undefined;

        const { row, accessDecision, accountActor, inputDisposition, inputDeliveryIssue } = await captureReadSnapshot(tx =>
            readCommittedSessionMessageInTx(tx, { accountId: userId, sessionId, localId, authentication, targetMachineId,
                includeClaimedInput: request.query.include === SESSION_MESSAGE_CLAIMED_INPUT_QUERY_V1,
                includeRetainedInput: request.query.include === SESSION_MESSAGE_RETAINED_INPUT_QUERY_V1 }));
        if (accessDecision.status === "authentication_required") {
            return reply.code(403).send({ error: "team_authentication_required" });
        }
        if (accessDecision.status === "authentication_unavailable") {
            return reply.code(503).send({ error: "team_authentication_unavailable" });
        }
        if (accessDecision.status !== "allowed") {
            return reply.code(404).send({ error: 'Session not found' });
        }
        if (!row) {
            return reply.code(404).send({ error: 'Message not found', ...(inputDisposition ? { inputDisposition } : {}) });
        }

        const isOwner = accessDecision.access.level === 'owner';
        const notDelivered = projectSessionNotDeliveredForRecipient(row.deliveryResolution?.notDelivered, isOwner);
        const messageRole = parseSessionMessageRole(row.messageRole);
        return reply.send({
            message: {
                id: row.id,
                seq: row.seq,
                localId: row.localId,
                ...(typeof row.sidechainId === "string" && row.sidechainId ? { sidechainId: row.sidechainId } : {}),
                ...(messageRole ? { messageRole } : {}),
                content: projectSessionDiagnosticContentForRecipient(row.content, isOwner),
                accountActor,
                ...projectSessionInputAdmissionReceipt(row.inputAdmissionReceipt),
                ...(row.acceptedTurnId ? { acceptedTurnId: row.acceptedTurnId } : {}),
                ...(row.turnStartWitnessId ? { turnStartWitnessId: row.turnStartWitnessId } : {}),
                ...(row.turn ? { turn: row.turn } : {}),
                ...(inputDeliveryIssue ? { inputDeliveryIssue } : {}),
                ...(() => {
                    const deliveryResolution = readStoredSessionMessageDeliveryResolutionV1(row.deliveryResolution);
                    return deliveryResolution ? { deliveryResolution } : {};
                })(),
                ...(row.deliveryResolution?.reactionWithdrawn === true ? { reactionWithdrawn: true as const } : {}),
                ...(notDelivered ? { notDelivered } : {}),
                ...projectSessionFollowWakeBatchDelivery(row),
                createdAt: row.createdAt.getTime(),
                updatedAt: row.updatedAt.getTime(),
                ...(row.sourceCreatedAt ? { sourceCreatedAt: row.sourceCreatedAt.getTime() } : {}),
                ...(row.sourceUpdatedAt ? { sourceUpdatedAt: row.sourceUpdatedAt.getTime() } : {}),
                ...(() => {
                    const provenance = SessionTranscriptObservationProvenanceV1Schema.safeParse(row.transcriptObservationProvenance);
                    return provenance.success ? { transcriptObservationProvenance: provenance.data } : {};
                })(),
            },
        });
    });

    app.get('/v1/sessions/:sessionId/messages', {
        preSerialization: projectSessionTurnWaitingHttpResponse,
        schema: {
            params: z.object({
                sessionId: z.string()
            }),
            querystring: z.optional(z.object({
                messageId: z.optional(z.string().check(z.minLength(1))),
                messageSeq: z.optional(z.pipe(
                    z.pipe(z.string().check(z.regex(/^(0|[1-9][0-9]*)$/)), z.transform(Number)),
                    SessionMessageSelectionSeqV1Schema,
                )),
                includeToolOutput: z.optional(z.literal("true")),
                scope: z.optional(z.enum(["main", "sidechain", "all"])),
                sidechainId: z.optional(z.string().check(z.minLength(1))),
                targetExecutionRunId: z.optional(z.string().check(z.minLength(1))),
                limit: z.optional(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1))),
                beforeSeq: z.optional(z.coerce.number().check(z.int(), z.minimum(1))),
                afterSeq: z.optional(z.coerce.number().check(z.int(), z.minimum(0))),
                role: z.optional(SessionMessageRoleSchema),
                roles: z.optional(z.string()),
                projection: z.optional(z.enum(["externalShareableV1", "turns", "activity"])),
            }).check(z.superRefine((value, ctx) => {
                if (value.includeToolOutput === "true" && value.projection !== undefined) {
                    ctx.addIssue({ code: "custom", message: "Tool output cannot be combined with a projection" });
                }
                if (value.messageId !== undefined && value.messageSeq !== undefined) {
                    ctx.addIssue({ code: "custom", message: "Select a message by ID or sequence" });
                }
                if ((value.messageId !== undefined || value.messageSeq !== undefined) && (value.beforeSeq !== undefined
                    || value.afterSeq !== undefined || value.limit !== undefined || value.projection !== undefined)) {
                    ctx.addIssue({
                        code: "custom",
                        message: "Exact message selection and history paging or projection are mutually exclusive",
                    });
                }
                if (value.beforeSeq !== undefined && value.afterSeq !== undefined) {
                    ctx.addIssue({
                        code: "custom",
                        message: 'beforeSeq and afterSeq are mutually exclusive',
                    });
                }
                if (value.scope === "sidechain" && typeof value.sidechainId !== "string") {
                    ctx.addIssue({
                        code: "custom",
                        message: "sidechainId is required when scope=sidechain",
                    });
                }
                if (value.projection === "turns" && value.afterSeq !== undefined) {
                    ctx.addIssue({
                        code: "custom",
                        message: "projection=turns pages backwards only",
                    });
                }
                if (value.projection === "turns" && value.scope === "all") {
                    // A turn is an ordering within ONE chain; interleaving chains would pair a
                    // prompt with a reply from a different conversation.
                    ctx.addIssue({
                        code: "custom",
                        message: "projection=turns requires a single chain scope",
                    });
                }
                if (
                    value.projection === "externalShareableV1"
                    && value.limit !== undefined
                    && value.limit > EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_PAGE_ROWS_V1
                ) {
                    ctx.addIssue({
                        code: "custom",
                        path: ["limit"],
                        message: `externalShareableV1 pages are limited to ${EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_PAGE_ROWS_V1} rows`,
                    });
                }
            }))),
            response: {
                200: SessionTranscriptMessagePageResponseSchema,
                304: z.undefined(),
                400: z.looseObject({
                    error: z.string(),
                    code: z.string(),
                }),
                403: z.union([
                    z.strictObject({ error: z.literal("team_authentication_required") }),
                    z.strictObject({ error: z.literal(PRESENT_USER_REQUIRED_ERROR) }),
                    z.strictObject({ error: z.literal("credential_scope_denied") }),
                ]),
                404: z.strictObject({ error: z.string() }),
                503: z.union([
                    SessionTranscriptStoredContentUnavailableResponseSchema,
                    z.strictObject({ error: z.literal("team_authentication_unavailable") }),
                ]),
            },
        },
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "session.messages"),
            apiTokenSessionAction: "session.transcript.get",
        },
    }, async (request, reply) => {
        const result = await readSessionMessagePage({ userId: request.userId, sessionId: request.params.sessionId, authentication: readSessionAccessAuthenticationFromRequest(request), query: request.query, previewRequest: request });
        if (result.status === 200) {
            const structuralEtag = computeSessionMessagePageStructuralEtag(request.params.sessionId, result.body);
            if (structuralEtag !== null) {
                return sendJsonWithHttpEntityTag(request, reply, result.body, structuralEtag);
            }
            const projectedForValidator = projectSessionTurnWaitingCompatibility(
                result.body,
                readAccountStoredContentCompatibilityForHttpRequest(request),
            );
            return sendJsonWithHttpEntityTag(request, reply, projectedForValidator);
        }
        return reply.code(result.status).send(result.body);
    });

    for (const epoch of [2, 3] as const) app.post(`/v${epoch}/sessions/:sessionId/transcript/import`, {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                sessionId: z.string(),
            }),
            body: epoch === 3 ? SessionHistoricalTranscriptImportV3Schema : z.object({
                items: z.array(z.object({
                    localId: z.string().check(z.trim(), z.minLength(1)),
                    content: SessionStoredMessageContentSchema,
                    usageTimingV1: z.optional(z.nullable(UsageTimingBoundsV1Schema)),
                    messageRole: z.optional(SessionMessageRoleSchema),
                })).check(z.minLength(1), z.maxLength(SESSION_HISTORICAL_TRANSCRIPT_IMPORT_MAX_ITEMS)),
            }),
            response: {
                200: z.strictObject({
                    imported: z.number().check(z.int(), z.minimum(0)),
                    cursor: z.nullable(z.number().check(z.int(), z.minimum(0))),
                }),
                400: z.strictObject({ error: z.literal("Invalid parameters"), code: z.optional(z.string()) }),
                403: z.strictObject({ error: z.literal("Forbidden") }),
                404: z.strictObject({ error: z.literal("Session not found") }),
                500: z.strictObject({ error: z.literal("Failed to import transcript") }),
            },
        },
    }, async (request, reply) => {
        const { sessionId } = request.params;
        const body = request.body as Readonly<{
            items: readonly HistoricalSessionTranscriptImportItem[];
        }>;
        const result = await importHistoricalSessionTranscript({
            actorUserId: request.userId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            sessionId,
            items: body.items,
        });
        if (!result.ok) {
            if (result.error === "forbidden") {
                return reply.code(403).send({ error: "Forbidden" });
            }
            if (result.error === "session-not-found") {
                return reply.code(404).send({ error: "Session not found" });
            }
            if (result.error === "internal") {
                return reply.code(500).send({ error: "Failed to import transcript" });
            }
            return reply.code(400).send({
                error: "Invalid parameters",
                ...(result.code ? { code: result.code } : {}),
            });
        }
        return reply.send({
            imported: result.imported,
            cursor: result.cursor,
        });
    });

    app.post('/v2/sessions/:sessionId/messages', {
        preHandler: app.authenticate,
        config: {
            restrictedCredentialBinding: { scope: "session", session: "params.sessionId" },
            apiTokenSessionAction: "session.message.send",
        },
        schema: {
            params: z.object({
                sessionId: z.string(),
            }),
            body: z.union([
                z.object({
                    ciphertext: z.string().check(z.minLength(1)),
                    localId: z.optional(z.string()),
                    usageTimingV1: UsageWriteTimingBoundsV1Schema,
                    sidechainId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
                    messageRole: z.optional(z.unknown()),
                    sessionEventType: z.optional(z.literal("ready")),
                    // Released callers may still send this retired hint. It is
                    // parsed only for compatibility and never selects admission.
                    transcriptOnly: z.optional(z.boolean()),
                }),
                z.object({
                    content: SessionStoredMessageContentSchema,
                    localId: z.optional(z.string()),
                    usageTimingV1: UsageWriteTimingBoundsV1Schema,
                    sidechainId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
                    messageRole: z.optional(z.unknown()),
                    sessionEventType: z.optional(z.literal("ready")),
                    // See the encrypted arm above. Public writes always retain
                    // authenticated Account authorship.
                    transcriptOnly: z.optional(z.boolean()),
                }),
            ]),
            response: {
                200: CreateSessionMessageResponse200Schema,
                400: z.looseObject({ error: z.literal('Invalid parameters'), code: z.optional(z.string()) }),
                403: z.union([
                    z.strictObject({ error: z.literal('forbidden'), code: z.enum(['session_access_forbidden', 'team_seat_required']) }),
                    z.object({ error: z.literal('Forbidden') }),
                    z.strictObject({ error: z.literal("team_authentication_required") }),
                    z.strictObject({ error: z.literal('machine_reach_denied'), details: MachineReachDenialDetailsV1Schema }),
                    z.strictObject({ error: z.literal(PRESENT_USER_REQUIRED_ERROR) }),
                    z.strictObject({ error: z.literal("credential_scope_denied") }),
                ]),
                404: z.object({ error: z.literal('Session not found') }),
                500: z.object({ error: z.literal('Failed to create message') }),
                503: z.strictObject({ error: z.literal("team_authentication_unavailable") }),
            },
        },
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;
        const body = request.body;
        const trustedSessionEventType = body.sessionEventType === "ready" ? "ready" : undefined;
        const localId = typeof body.localId === "string" ? body.localId : undefined;
        const parsedSidechainId = parseSessionMessageSidechainId(body.sidechainId, { emptyString: "invalid" });
        if (!parsedSidechainId.ok) {
            return reply.code(400).send({ error: "Invalid parameters", code: "invalid-sidechain-id" });
        }
        const sidechainId = parsedSidechainId.sidechainId;

        const headerKey = request.headers["idempotency-key"];
        const idempotencyKey =
            typeof headerKey === "string"
                ? headerKey
                : Array.isArray(headerKey) && typeof headerKey[0] === "string"
                    ? headerKey[0]
                    : null;

        const effectiveLocalId = localId ?? idempotencyKey ?? null;

        // The Agent-transition divider local-ID namespace is reserved. Only the
        // owner-only transition service may pass one to `createSessionMessage`;
        // a generic client ingress must never mint or overwrite a divider row.
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        if (isSessionAgentTransitionDividerLocalId(effectiveLocalId)
            || (authentication.sentByEmbedVisitor && effectiveLocalId !== null
                && (isHostSentLocalId(effectiveLocalId) || isApprovalResultLocalIdV1(effectiveLocalId)
                    || isSessionReactionWakeLocalIdV1(effectiveLocalId)))) {
            return reply.code(400).send({
                error: "Invalid parameters",
                code: "session_message_reserved_local_id",
            });
        }

        // This public route is an authenticated Account boundary. Transcript-only
        // observation is reserved for the existing publisher/runtime owners; a
        // caller-controlled flag must never suppress immutable human authorship.
        const driveCaller = readRequestMachineDriveCaller(request);
        const inputAdmission = {
            inputAdmission: "authenticatedAccount" as const,
            authentication,
            ...(driveCaller
                ? {
                    driveReach: {
                        ...driveCaller,
                        resolveCurrentSessionMachine: app.resolveCurrentSessionMachine,
                    },
                }
                : {}),
        };
        const result =
            "content" in body
                ? await createSessionMessage({
                      actorUserId: userId,
                      ...inputAdmission,
                      sessionId,
                      content: body.content,
                      localId: effectiveLocalId,
                      usageTimingV1: body.usageTimingV1,
                      sidechainId,
                      messageRole: body.messageRole,
                      ...(trustedSessionEventType ? { trustedSessionEventType } : {}),
                  })
                : await createSessionMessage({
                      actorUserId: userId,
                      ...inputAdmission,
                      sessionId,
                      ciphertext: body.ciphertext,
                      localId: effectiveLocalId,
                      usageTimingV1: body.usageTimingV1,
                      sidechainId,
                      messageRole: body.messageRole,
                      ...(trustedSessionEventType ? { trustedSessionEventType } : {}),
                  });

        if (!result.ok) {
            if (result.error === "invalid-params") {
                const payload: { error: "Invalid parameters"; code?: string } = { error: "Invalid parameters" };
                if ("code" in result && typeof result.code === "string") payload.code = result.code;
                return reply.code(400).send(payload);
            }
            if (result.error === "local-id-conflict") return reply.code(400).send({ error: "Invalid parameters", code: "session_input_idempotency_conflict" });
            if (result.error === "forbidden") {
                if (result.code === "machine_reach_denied") {
                    return reply.code(403).send({ error: result.code, details: result.details });
                }
                if (result.code === "team_authentication_required") return reply.code(403).send({ error: result.code });
                if (result.code === "team_authentication_unavailable") return reply.code(503).send({ error: result.code });
                return reply.code(403).send(result.code === "session_access_forbidden" || result.code === "team_seat_required"
                    ? { error: result.error, code: result.code }
                    : { error: "Forbidden" });
            }
            if (result.error === "session-not-found") return reply.code(404).send({ error: "Session not found" });
            if ("databaseErrorCause" in result && result.databaseErrorCause !== undefined) {
                throw result.databaseErrorCause;
            }
            return reply.code(500).send({ error: "Failed to create message" });
        }

        if (result.didWrite || result.didUpdate) {
            const publishedMessage = {
                ...result.message,
                accountActor: await resolveSessionMessageAccountActor(result.message),
            };
            const buildMessageUpdate = result.didWrite ? buildNewMessageUpdate : buildMessageUpdatedUpdate;
            const options = result.attentionImpact ? { attentionImpact: result.attentionImpact } : undefined;
            for (const { accountId, cursor } of result.recipientCursors) {
                const payload = options
                    ? buildMessageUpdate(publishedMessage, sessionId, cursor, randomKeyNaked(12), options)
                    : buildMessageUpdate(publishedMessage, sessionId, cursor, randomKeyNaked(12));
                void eventRouter.emitUpdate({
                    userId: accountId,
                    payload,
                    recipientFilter: { type: 'all-interested-in-session', sessionId },
                    deliveryAccess: result.deliveryAccess,
                });
            }
        }
        if (result.didWrite) {
            await publishSessionReadyProjectionUpdate({
                sessionId,
                readyProjection: result.readyProjection,
            });
        }


        const messagePayload = {
            id: result.message.id,
            seq: result.message.seq,
            localId: result.message.localId,
            createdAt: result.message.createdAt.getTime(),
        };
        const responsePayload = result.didUpdate
            ? { didWrite: result.didWrite, didUpdate: true as const, message: messagePayload }
            : { didWrite: result.didWrite, message: messagePayload };
        return reply.send(recordAssembledResponse(CreateSessionMessageResponse200Schema, responsePayload));
    });
}
